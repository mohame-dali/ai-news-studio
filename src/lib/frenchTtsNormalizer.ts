/**
 * frenchTtsNormalizer.ts — Normalisation déterministe du texte français pour la TTS.
 *
 * But : transformer un texte français écrit (scripts, dépêches, titres) en
 * texte brut prononçable par un moteur TTS, sans SSML et sans anglais.
 * Les nombres deviennent des mots français, les devises et les pourcentages
 * sont épelés, les dates et les ordinaux sont lus à voix haute, et les
 * sigles courants sont épelés lettre par lettre.
 *
 * Portée :
 * - Cardinaux de 0 à 999 999 999 999 (au-delà, le nombre est laissé en chiffres).
 * - Décimales à virgule française (« 12,5 » → « douze virgule cinq »).
 * - Années lues comme des cardinaux (« 2026 » → « deux mille vingt-six »).
 * - Devises € et $ (singulier/pluriel, centimes/« cents » le cas échéant).
 * - Pourcentages (« 50 % » → « cinquante pour cent »).
 * - Dates (« 12 mars 2026 », « 1er mars ») ; ordinaux 1er–10e (et au-delà,
 *   par règle générique).
 * - Sigles épelés : ONU, UE, OTAN, CNRS, SNCF, RATP, AFP, RSA.
 *
 * Décisions (choix les plus forts là où la consigne laissait un doute) :
 * - Orthographe rectifiée de 1990 : trait d'union partout sauf « et » pour
 *   21, 31, 41, 51, 61, 71 (« vingt et un », « quatre-vingt-dix-neuf »).
 * - La virgule est le séparateur décimal ; le point ou l'espace entre
 *   groupes de trois chiffres est un séparateur de milliers
 *   (« 1.234 » → « mille deux cent trente-quatre »). Un point suivi d'une ou
 *   deux décimales seulement (« 12.5 ») est lu comme une décimale.
 * - U+202F (espace fine insécable) et U+00A0 sont ramenés à une espace
 *   simple : ce sont des préoccupations typographiques, pas TTS.
 * - La partie décimale est lue comme un cardinal (« 12,05 » → « douze
 *   virgule cinq ») : les zéros non significatifs ne sont pas prononcés.
 * - Les sigles ne sont PAS développés en noms complets : l'épellation
 *   lettre par lettre préserve l'alignement avec le texte source (utile
 *   pour les sous-titres et le suivi mot à mot).
 * - Un nombre négatif isolé (« -5 ») devient « moins cinq ». Une plage
 *   (« 2026-2027 ») garde son trait d'union entre les deux années lues.
 * - Le jour « 1 » d'une date se lit « premier » (« 1 mars » → « premier mars »).
 *
 * NON BRANCHÉ — À LIRE AVANT TOUT CÂBLAGE :
 * Ce module n'est PAS branché sur `cleanTextForTts` (ni sur aucune autre
 * étape de la chaîne TTS). Le brancher changerait le texte réellement
 * prononcé sans changer les sous-titres ni les timings d'alignement, ce qui
 * créerait une divergence texte parlé / texte affiché — le même risque que
 * celui documenté pour `prosodyShaper.ts` (P5). Le câblage éventuel est une
 * décision de milestone ultérieure, à accompagner d'une mise à jour conjointe
 * de l'alignement et des sous-titres.
 *
 * Le module est pur et déterministe : aucune entrée/sortie, aucun
 * Math.random, aucun Date.now. Zéro import.
 */

const UNITS: string[] = [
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

const TENS: string[] = [
  "",
  "",
  "vingt",
  "trente",
  "quarante",
  "cinquante",
  "soixante",
];

/** Nombres de 0 à 99. */
function under100(n: number): string {
  if (n < 17) return UNITS[n];
  if (n < 20) return "dix-" + UNITS[n - 10];
  if (n < 70) {
    const t = Math.floor(n / 10);
    const r = n % 10;
    if (r === 0) return TENS[t];
    if (r === 1) return TENS[t] + " et un";
    return TENS[t] + "-" + UNITS[r];
  }
  if (n < 80) {
    const r = n - 60;
    if (r === 11) return "soixante et onze";
    return "soixante-" + under100(r);
  }
  if (n < 90) {
    const r = n - 80;
    if (r === 0) return "quatre-vingts";
    return "quatre-vingt-" + UNITS[r];
  }
  return "quatre-vingt-" + under100(10 + (n - 90));
}

/** Nombres de 0 à 999. */
function under1000(n: number): string {
  if (n < 100) return under100(n);
  const h = Math.floor(n / 100);
  const r = n % 100;
  const head = h === 1 ? "cent" : UNITS[h] + " cent" + (r === 0 ? "s" : "");
  return r === 0 ? head : head + " " + under100(r);
}

const MAX_SUPPORTED = 999_999_999_999;

/**
 * Cardinal français d'un entier, ou `null` si hors portée (négatif mis à part,
 * non entier, ou > 999 999 999 999). Le zéro est « zéro ».
 */
function cardinal(n: number): string | null {
  if (!Number.isInteger(n) || n < 0 || n > MAX_SUPPORTED) return null;
  if (n === 0) return "zéro";
  const parts: string[] = [];
  const milliards = Math.floor(n / 1_000_000_000);
  const millions = Math.floor(n / 1_000_000) % 1000;
  const mille = Math.floor(n / 1000) % 1000;
  const rest = n % 1000;
  if (milliards > 0) {
    parts.push(
      milliards === 1 ? "un milliard" : under1000(milliards) + " milliards",
    );
  }
  if (millions > 0) {
    parts.push(
      millions === 1 ? "un million" : under1000(millions) + " millions",
    );
  }
  if (mille > 0) {
    parts.push(mille === 1 ? "mille" : under1000(mille) + " mille");
  }
  if (rest > 0) parts.push(under1000(rest));
  return parts.join(" ");
}

/** Comme `cardinal`, avec « moins » pour les négatifs. `null` si hors portée. */
function numberWords(n: number): string | null {
  if (n < 0) {
    const w = cardinal(-n);
    return w === null ? null : "moins " + w;
  }
  return cardinal(n);
}

const ORDINAL_WORDS: Record<number, string> = {
  1: "premier",
  2: "deuxième",
  3: "troisième",
  4: "quatrième",
  5: "cinquième",
  6: "sixième",
  7: "septième",
  8: "huitième",
  9: "neuvième",
  10: "dixième",
};

/** Ordinal français (« premier », « deuxième », …). `null` si hors portée. */
function ordinalWord(n: number, feminine: boolean): string | null {
  if (n === 1) return feminine ? "première" : "premier";
  if (n <= 10) return ORDINAL_WORDS[n] ?? null;
  const w = cardinal(n);
  if (w === null) return null;
  if (w.endsWith("f")) return w.slice(0, -1) + "vième"; // neuf → neuvième
  if (w.endsWith("q")) return w.slice(0, -1) + "uième"; // cinq → cinquième
  if (w.endsWith("s")) return w.slice(0, -1) + "ième"; // quatre-vingts, cents
  if (w.endsWith("e")) return w.slice(0, -1) + "ième"; // mille, onze
  return w + "ième";
}

/**
 * Un nombre écrit à la française : séparateurs de milliers (espace, espace
 * insécable, U+202F ou point entre groupes de trois chiffres), décimale à
 * virgule, ou point décimal suivi d'une ou deux décimales (« 12.5 »).
 * Le signe « - » n'est accepté qu'en début de nombre (pas après un mot ou
 * un chiffre, pour ne pas avaler le trait d'union d'une plage « 2026-2027 »).
 */
const NUM_PATTERN =
  "(?<![\\w])-?(?:\\d{1,3}(?:[ \\u00A0\\u202F.]\\d{3})+(?:,\\d+)?" +
  "|\\d+\\.\\d{1,2}(?!\\d)" +
  "|\\d+(?:,\\d+)?)";

/** Résultat de l'analyse d'un jeton numérique. */
interface ParsedNumber {
  negative: boolean;
  intPart: number;
  /** Partie décimale (null si le nombre est entier). */
  fracPart: number | null;
}

function parseFrenchNumber(raw: string): ParsedNumber | null {
  const negative = raw.startsWith("-");
  const body = negative ? raw.slice(1) : raw;
  let intStr = body;
  let fracStr: string | undefined;
  if (body.includes(",")) {
    const cleaned = body.replace(/[ \u00A0\u202F.]/g, "");
    const split = cleaned.split(",");
    intStr = split[0];
    fracStr = split[1];
  } else {
    const dotDecimal = /^(\d+)\.(\d{1,2})$/.exec(body);
    if (dotDecimal) {
      intStr = dotDecimal[1];
      fracStr = dotDecimal[2];
    } else {
      intStr = body.replace(/[ \u00A0\u202F.]/g, "");
    }
  }
  const intPart = Number(intStr);
  if (!Number.isSafeInteger(intPart)) return null;
  let fracPart: number | null = null;
  if (fracStr !== undefined) {
    fracPart = Number(fracStr);
    if (!Number.isSafeInteger(fracPart)) return null;
  }
  return { negative, intPart, fracPart };
}

/** « 12,5 » → « douze virgule cinq » ; « 2026 » → « deux mille vingt-six ». */
function plainNumberWords(raw: string): string | null {
  const parsed = parseFrenchNumber(raw);
  if (!parsed) return null;
  const signedInt = parsed.negative ? -parsed.intPart : parsed.intPart;
  const intWords = numberWords(signedInt);
  if (intWords === null) return null;
  if (parsed.fracPart !== null && parsed.fracPart > 0) {
    const fracWords = numberWords(parsed.fracPart);
    if (fracWords === null) return null;
    return intWords + " virgule " + fracWords;
  }
  return intWords;
}

const MONTHS = [
  "janvier",
  "février",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "août",
  "septembre",
  "octobre",
  "novembre",
  "décembre",
];

const DATE_RE = new RegExp(
  "\\b(\\d{1,2})(?:er|ère|re)?\\s+(" +
    MONTHS.join("|") +
    ")(?:\\s+(\\d{4}))?\\b",
  "gi",
);

const CURRENCY_RE = new RegExp(
  "(" + NUM_PATTERN + ")\\s*([€$])|([€$])\\s*(" + NUM_PATTERN + ")",
  "g",
);

const PERCENT_RE = new RegExp("(" + NUM_PATTERN + ")\\s*%", "g");

const ORDINAL_RE = /\b(\d+)(ère|er|re|e)\b/g;

const NUMBER_RE = new RegExp("(" + NUM_PATTERN + ")", "g");

/** Sigles épelés lettre par lettre (jamais développés en noms complets). */
const ACRONYMS = ["ONU", "UE", "OTAN", "CNRS", "SNCF", "RATP", "AFP", "RSA"];
const ACRONYM_RE = new RegExp("\\b(" + ACRONYMS.join("|") + ")\\b", "g");

function currencyWords(raw: string, symbol: string): string | null {
  const parsed = parseFrenchNumber(raw);
  if (!parsed) return null;
  const signedInt = parsed.negative ? -parsed.intPart : parsed.intPart;
  const absInt = Math.abs(signedInt);
  const unit = symbol === "€" ? "euro" : "dollar";
  const unitPlural = symbol === "€" ? "euros" : "dollars";
  const subUnit = symbol === "€" ? "centime" : "cent";
  const subUnitPlural = symbol === "€" ? "centimes" : "cents";
  const intWords = numberWords(signedInt);
  if (intWords === null) return null;
  if (parsed.fracPart !== null && parsed.fracPart > 0) {
    const fracWords = numberWords(parsed.fracPart);
    if (fracWords === null) return null;
    const subWord = parsed.fracPart === 1 ? subUnit : subUnitPlural;
    if (absInt === 0) return fracWords + " " + subWord;
    const unitWord = absInt === 1 ? unit : unitPlural;
    return intWords + " " + unitWord + " " + fracWords + " " + subWord;
  }
  return intWords + " " + (absInt === 1 ? unit : unitPlural);
}

/**
 * Normalise un texte français pour la synthèse vocale : nombres, devises,
 * pourcentages, dates, ordinaux et sigles sont transformés en mots
 * prononçables. Le reste du texte (ponctuation, structure des phrases) est
 * préservé tel quel. Fonction pure et déterministe.
 *
 * Une entrée vide ou composée uniquement d'espaces est renvoyée telle quelle.
 */
export function normalizeFrenchForTts(text: string): string {
  if (text.trim() === "") return text;

  // U+202F et U+00A0 sont typographiques : on les ramène à une espace simple.
  let out = text.replace(/[\u00A0\u202F]/g, " ");

  out = out.replace(DATE_RE, (_match, day: string, month: string, year?: string) => {
    const d = Number(day);
    const dayWord = d === 1 ? "premier" : (cardinal(d) ?? day);
    let result = dayWord + " " + month.toLowerCase();
    if (year !== undefined) {
      const yearWords = cardinal(Number(year));
      result += " " + (yearWords ?? year);
    }
    return result;
  });

  out = out.replace(
    CURRENCY_RE,
    (_match, numBefore?: string, symBefore?: string, symAfter?: string, numAfter?: string) => {
      const raw = numBefore ?? numAfter;
      const symbol = symBefore ?? symAfter;
      if (raw === undefined || symbol === undefined) return _match;
      return currencyWords(raw, symbol) ?? _match;
    },
  );

  out = out.replace(PERCENT_RE, (_match, raw: string) => {
    const words = plainNumberWords(raw);
    return words === null ? _match : words + " pour cent";
  });

  out = out.replace(ORDINAL_RE, (_match, digits: string, suffix: string) => {
    const n = Number(digits);
    const feminine = suffix === "ère" || suffix === "re";
    return ordinalWord(n, feminine) ?? _match;
  });

  out = out.replace(NUMBER_RE, (_match, raw: string) => {
    return plainNumberWords(raw) ?? _match;
  });

  out = out.replace(ACRONYM_RE, (match) => match.split("").join(" "));

  return out;
}
