/**
 * AI News Studio — Prosodie française sûre (pur, déterministe, sans SSML).
 *
 * Verdict de livraison (vérifié, voir ci-dessous) : la voix Edge ne reçoit
 * JAMAIS de SSML brut. Les pauses et le tempo 0,92x s'appliquent au niveau
 * WAV / FFmpeg (concaténation de segments + `atempo` + silences), jamais
 * par des balises injectées dans le texte.
 *
 * Preuves (lues en direct, `main` @ d05d97e7) :
 * - `package.json:39` : `msedge-tts` ^2.1.1 ; `server/handlers/ttsHandler.ts:9`
 *   importe `MsEdgeTTS`, `:2325` appelle `tts.toStream(cleanText)`.
 * - La bibliothèque `msedge-tts` (README, github.com/Migushthe2nd/MsEdgeTTS)
 *   n'accepte via `toStream()` qu'un gabarit SSML fixe
 *   `<speak><voice><prosody rate pitch volume>${input}</prosody></voice></speak>`
 *   et ne documente que `speak` / `voice` / `prosody` : `<break>`, `<say-as>`,
 *   `<phoneme>` ne sont pas supportés par cette surface. `rawToStream()` existe
 *   mais n'est utilisé nulle part dans le dépôt et son acceptation de `<break>`
 *   par l'API Read Aloud en direct n'est pas vérifiable via l'API GitHub.
 * - `server/handlers/ttsHandler.ts:1118-1125` (`cleanTextForTts`) supprime
 *   de toute façon toute balise `<...>` avant synthèse : du SSML injecté
 *   serait effacé (ou lu à voix haute) au lieu d'être interprété.
 * Conclusion : texte brut pour Edge / Kokoro / Piper, prosodie appliquée
 * après synthèse via `buildProsodyFfmpegFilter()` (voir ci-dessous).
 */

export const PROSODY_PAUSE_SENTENCE_MS = 350;
export const PROSODY_PAUSE_CLAUSE_MS = 200;
export const PROSODY_KPI_RATE = 0.92;
export const PROSODY_MAX_WPM = 150;
/** msedge-tts ne supporte pas `<break>` / `<prosody>` injectés (voir l'en-tête). */
export const EDGE_RAW_SSML_SUPPORTED = false;

export interface ProsodyUnit {
  /** Texte normalisé de l'unité, prêt pour la synthèse (sans aucune balise). */
  text: string;
  /** Pause à insérer après l'unité, en millisecondes. */
  pauseAfterMs: number;
  /** Tempo de l'unité : 1, ou 0,92 sur les chiffres clés (KPI). */
  rate: number;
  /** Vrai si l'unité contient une expression chiffrée clé. */
  hasKeyNumber: boolean;
}

export interface ProsodyPlan {
  units: ProsodyUnit[];
  /** Texte complet normalisé, sans aucune balise (sûr pour Edge / Kokoro / Piper). */
  plainText: string;
  /** Somme des pauses du plan, en millisecondes. */
  totalPauseMs: number;
}

const FRENCH_UNITS = [
  "zéro",
  "un",
  "deux",
  "trois",
  "quatre",
  "cinq",
  "six",
  "sept",
  "huit",
  "neuf",
  "dix",
  "onze",
  "douze",
  "treize",
  "quatorze",
  "quinze",
  "seize",
];

const FRENCH_TENS: Record<number, string> = {
  20: "vingt",
  30: "trente",
  40: "quarante",
  50: "cinquante",
  60: "soixante",
  80: "quatre-vingt",
};

/** Règles de normalisation française : nombres 0–9999, décimales, %, €. */
function numberBelow100(n: number): string {
  if (n < 17) return FRENCH_UNITS[n];
  if (n < 20) return `dix-${FRENCH_UNITS[n - 10]}`;
  if (n < 70) {
    const ten = Math.floor(n / 10) * 10;
    const unit = n % 10;
    if (unit === 0) return FRENCH_TENS[ten];
    if (unit === 1) return `${FRENCH_TENS[ten]} et un`;
    return `${FRENCH_TENS[ten]}-${FRENCH_UNITS[unit]}`;
  }
  if (n < 80) {
    // 70–79 : soixante-dix, soixante et onze, soixante-douze…
    if (n === 71) return "soixante et onze";
    return `soixante-${numberBelow100(n - 60)}`;
  }
  // 80–99 : quatre-vingts, quatre-vingt-un, quatre-vingt-dix-sept…
  if (n === 80) return "quatre-vingts";
  return `quatre-vingt-${numberBelow100(n - 80)}`;
}

function numberBelow1000(n: number): string {
  if (n < 100) return numberBelow100(n);
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  const head = hundreds === 1 ? "cent" : `${FRENCH_UNITS[hundreds]} cents`;
  if (rest === 0) return head;
  // « deux cents » perd son « s » dès qu'un autre nombre suit.
  const headFollowed = hundreds === 1 ? "cent" : `${FRENCH_UNITS[hundreds]} cent`;
  return `${headFollowed} ${numberBelow100(rest)}`;
}

/** Écrit un entier 0–9999 en lettres françaises. */
export function frenchNumberToWords(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 9999) return String(n);
  if (n < 1000) return numberBelow1000(n);
  const thousands = Math.floor(n / 1000);
  const rest = n % 1000;
  const head = thousands === 1 ? "mille" : `${numberBelow1000(thousands)} mille`;
  if (rest === 0) return head;
  return `${head} ${numberBelow1000(rest)}`;
}

/** Acronymes préservés tels quels (ONU, PIB, SMIC…) : on ne les épelle pas. */
const ACRONYM_REGEX = /^[A-ZÉÈÊÀÂÎÔÛÇ]{2,}$/;

/** Nombre français : signe collé, séparateurs de milliers (espaces), décimale (, ou .). */
const FRENCH_NUMBER_REGEX =
  /([+-])?(\d{1,3}(?:[ \u00A0\u202F]\d{3})+|\d+)(?:[,.](\d+))?/g;

/**
 * Normalise un texte français pour la synthèse vocale : les nombres sont
 * écrits en lettres, « % » devient « pour cent », « € » devient
 * « euro(s) ». Les acronymes sont préservés. Aucune balise n'est produite :
 * la sortie est du texte brut, sûr pour Edge / Kokoro / Piper.
 */
export function normalizeFrenchText(raw: string): string {
  if (!raw) return "";
  let text = raw
    // Sécurité SSML : toute balise est supprimée (comme cleanTextForTts).
    .replace(/<[^>]*>/g, " ")
    // Espaces françaises avant ponctuation : normalisées en espace simple.
    .replace(/[\u00A0\u202F]+([%:;!?])/g, " $1")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "";

  text = text.replace(FRENCH_NUMBER_REGEX, (_match, sign, intPart, decPart) => {
    const digits = String(intPart).replace(/[\s\u00A0\u202F]/g, "");
    const intValue = Number.parseInt(digits, 10);
    if (!Number.isFinite(intValue) || intValue > 9999) return _match;
    const signWord = sign === "+" ? "plus " : sign === "-" ? "moins " : "";
    let words = frenchNumberToWords(intValue);
    if (decPart) {
      const decimalWords = decPart
        .split("")
        .map((d: string) => FRENCH_UNITS[Number.parseInt(d, 10)])
        .join(" ");
      words = `${words} virgule ${decimalWords}`;
    }
    return `${signWord}${words}`;
  });

  // « % » -> « pour cent » (après la conversion des nombres).
  text = text.replace(/\s*%\s*/g, " pour cent ");
  // « € » -> « euro » / « euros » selon le nombre qui précède.
  text = text.replace(/(\S+)\s*€/g, (_match, before) => {
    const singular = before === "un" || before === "1";
    return `${before} ${singular ? "euro" : "euros"}`;
  });
  // Acronymes : conservés tels quels (la conversion des nombres ne les touche pas).
  text = text
    .split(" ")
    .map((token) => (ACRONYM_REGEX.test(token) ? token : token))
    .join(" ");
  // Pas d'espace avant la ponctuation de fin de phrase.
  return text
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
}

/** Expression chiffrée clé (KPI) : nombre + %, €, millions, milliards… */
const KPI_REGEX =
  /(?:^|\s)(?:[+-]?\d[\d\s\u00A0\u202F,.]*\s*(?:%|€|euros?|millions?|milliards?|milliard)(?![A-Za-zÀ-ÿ])|(?:plus|moins)\s+\S+\s+pour\s+cent)/;

/** Fin de phrase (pause longue) / fin de proposition (pause courte). */
const SENTENCE_END_REGEX = /[.?!…]+$/;
const CLAUSE_END_REGEX = /[,;:]+$/;

/** Abréviations françaises qui ne terminent pas une phrase (« M. Dupont »). */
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

/**
 * Découpe un texte en unités prosodiques : chaque unité porte sa pause
 * (350 ms après . ! ? …, 200 ms après , ; :) et son tempo (0,92x sur les
 * chiffres clés). Déterministe : même entrée, même plan.
 */
export function splitProsodyUnits(rawText: string): ProsodyUnit[] {
  if (!rawText) return [];
  // Découpe sur la ponctuation en gardant le séparateur avec son unité.
  // Le KPI se détecte sur le texte BRUT (chiffres encore présents) ;
  // la normalisation en lettres vient ensuite.
  const rawPieces = rawText.match(/[^.?!…,;:]+(?:[.?!…,;:]+|$)/g) ?? [rawText];
  const units: ProsodyUnit[] = [];
  for (const rawPiece of rawPieces) {
    const text = normalizeFrenchText(rawPiece);
    if (!text) continue;
    const hasKeyNumber = KPI_REGEX.test(rawPiece);
    // « M. » ne coupe pas la phrase : on recolle à l'unité précédente.
    const lastWord = text.split(/\s+/).pop() ?? "";
    const isAbbreviation =
      /^[A-Za-zÀ-ÿ]+\.$/.test(lastWord) &&
      FRENCH_ABBREVIATIONS.has(lastWord.slice(0, -1).toLowerCase());
    if (isAbbreviation && units.length > 0) {
      const prev = units[units.length - 1];
      const mergedHasKeyNumber = prev.hasKeyNumber || hasKeyNumber;
      units[units.length - 1] = {
        ...prev,
        text: `${prev.text} ${text}`,
        pauseAfterMs: pauseForEnding(text),
        hasKeyNumber: mergedHasKeyNumber,
        rate: mergedHasKeyNumber ? PROSODY_KPI_RATE : prev.rate,
      };
      continue;
    }
    units.push({
      text,
      pauseAfterMs: pauseForEnding(text),
      rate: hasKeyNumber ? PROSODY_KPI_RATE : 1,
      hasKeyNumber,
    });
  }
  // La dernière unité ne porte pas de pause finale (fin de piste).
  if (units.length > 0) units[units.length - 1] = { ...units[units.length - 1], pauseAfterMs: 0 };
  return units;
}

function pauseForEnding(unitText: string): number {
  if (SENTENCE_END_REGEX.test(unitText)) return PROSODY_PAUSE_SENTENCE_MS;
  if (CLAUSE_END_REGEX.test(unitText)) return PROSODY_PAUSE_CLAUSE_MS;
  return 0;
}

/** Construit le plan prosodique complet d'un texte (déterministe). */
export function buildProsodyPlan(rawText: string): ProsodyPlan {
  const units = splitProsodyUnits(rawText);
  return {
    units,
    plainText: units.map((u) => u.text).join(" "),
    totalPauseMs: units.reduce((acc, u) => acc + u.pauseAfterMs, 0),
  };
}

/** Texte brut sûr pour tous les moteurs : garanti sans `<` ni `>`. */
export function planToPlainText(plan: ProsodyPlan): string {
  return plan.plainText.replace(/[<>]/g, "");
}

/**
 * Filtre FFmpeg déterministe appliquant le plan à l'audio déjà synthétisé.
 *
 * Entrée : durées mesurées de chaque unité (secondes, issues de l'alignement
 * mots du moteur TTS). Chaque unité subit `atempo=0.92` si elle porte un
 * chiffre clé, puis `apad` ajoute la pause (silence) prévue. Les unités sont
 * ensuite concaténées dans l'ordre. Aucun SSML n'est impliqué : la prosodie
 * vit au niveau WAV / FFmpeg, identique pour Edge, Kokoro et Piper.
 *
 * Exemple (2 unités) :
 * `[0:a]atempo=0.92,apad=whole_dur=3.35[u0];[1:a]apad=whole_dur=1.2[u1];[u0][u1]concat=n=2:v=0:a=1[out]`
 */
export function buildProsodyFfmpegFilter(
  plan: ProsodyPlan,
  unitDurationsSec: number[]
): string {
  const parts: string[] = [];
  const labels: string[] = [];
  plan.units.forEach((unit, i) => {
    const duration = unitDurationsSec[i] ?? 0;
    const effective = duration > 0 ? duration / unit.rate : 0;
    const padded = Math.max(0, effective + unit.pauseAfterMs / 1000);
    const chain =
      unit.rate !== 1
        ? `atempo=${unit.rate},apad=whole_dur=${padded.toFixed(3)}`
        : `apad=whole_dur=${padded.toFixed(3)}`;
    parts.push(`[${i}:a]${chain}[u${i}]`);
    labels.push(`[u${i}]`);
  });
  if (labels.length === 0) return "";
  parts.push(`${labels.join("")}concat=n=${labels.length}:v=0:a=1[out]`);
  return parts.join(";");
}
