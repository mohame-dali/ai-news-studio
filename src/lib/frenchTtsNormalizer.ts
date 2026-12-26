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
 * CARTE AFFICHAGE → PARLÉ (câblage homologué, Milestone 2 partie C) :
 * `normalizeFrenchForTtsWithMap` émet, en plus du texte parlé, une carte
 * `displayToSpokenMap` au format `DisplaySpokenTokenMapping` — la même
 * forme que celle de `parsePronunciationText` (`captionTextProcessor.ts`,
 * qui importe ce type d'ici pour ne garder qu'une seule définition).
 * Chaque jeton affiché (découpage sur les blancs, comme
 * `getSubtitleTokens`) pointe vers sa tranche de jetons parlés
 * (`spokenStartIndex` / `spokenEndIndex`, indices dans la liste plate des
 * jetons parlés). Le texte affiché n'est jamais modifié : seuls les jetons
 * parlés envoyés au moteur changent. Le consommateur de la carte
 * (`realignSpokenTimingsToDisplay` dans `ttsHandler.ts`) ré-exprime les
 * timings du moteur sur les jetons affichés ; si la carte ne permet pas de
 * réaligner, le handler retombe sur une estimation sur le texte affiché —
 * jamais de timings parlés divergents stockés.
 * Une tranche vide ne peut pas exister (le consommateur déréférence
 * `slice[0]`) : un jeton sans mot parlé propre — groupe « 000 » de
 * « 1 000 », partie entière nulle de « 0,50 € » — partage la tranche de
 * son voisin, donc il est surligné pendant les mots parlés qui le
 * concernent.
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

const NUMBER_RE = new RegExp("(" + NUM_PATTERN + ")", "g");

/** Nombre entier, décimal ou groupé, en un seul jeton (sans blanc). */
const WHOLE_NUMBER_RE = new RegExp("^(?:" + NUM_PATTERN + ")$");

/** Ordinal en un seul jeton (« 3e », « 1ère », « 10e »). */
const ORDINAL_CORE_RE = /^(\d+)(ère|er|re|e)$/;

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

// ---------------------------------------------------------------------------
// Carte affichage → parlé
// ---------------------------------------------------------------------------

/**
 * Correspondance entre un jeton affiché et ses jetons parlés — même forme
 * que celle produite par `parsePronunciationText` (`captionTextProcessor.ts`,
 * qui importe ce type d'ici). `spokenStartIndex` / `spokenEndIndex` sont des
 * indices dans la liste plate des jetons parlés (`spokenText` découpé sur
 * les blancs) ; la tranche n'est jamais vide (voir l'en-tête du module).
 */
export interface DisplaySpokenTokenMapping {
  displayIndex: number;
  displayToken: string;
  spokenStartIndex: number;
  spokenEndIndex: number;
  spokenTokens: string[];
  hasPronunciationHint: boolean;
}

export interface NormalizedTtsText {
  displayText: string;
  spokenText: string;
  displayToSpokenMap: DisplaySpokenTokenMapping[];
}

/** Découpage d'un jeton affiché en ponctuation / cœur / ponctuation. */
interface TokenParts {
  token: string;
  leading: string;
  core: string;
  trailing: string;
}

function splitTokenParts(token: string): TokenParts {
  // Un jeton sans lettre ni chiffre est un symbole seul (« € », « % », « , ») :
  // le symbole € / $ / % devient le cœur (avec sa ponctuation de fin éventuelle),
  // une ponctuation pure reste le cœur tel quel.
  if (!/[\p{L}\p{N}]/u.test(token)) {
    const symbol = token[0] === "€" || token[0] === "$" || token[0] === "%";
    if (symbol) {
      return { token, leading: "", core: token[0], trailing: token.slice(1) };
    }
    return { token, leading: "", core: token, trailing: "" };
  }
  let leading = "";
  let rest = token;
  while (rest.length > 0 && !/[\p{L}\p{N}]/u.test(rest[0])) {
    // Le « - » d'un nombre négatif fait partie du cœur, pas de la ponctuation.
    if (rest[0] === "-" && /^-\d/.test(rest)) break;
    leading += rest[0];
    rest = rest.slice(1);
  }
  let trailing = "";
  while (rest.length > 0 && !/[\p{L}\p{N}]/u.test(rest[rest.length - 1])) {
    trailing = rest[rest.length - 1] + trailing;
    rest = rest.slice(0, -1);
  }
  return { token, leading, core: rest, trailing };
}

/** Rattache la ponctuation d'ouverture au premier mot, celle de fin au dernier. */
function attachPunct(words: string[], leading: string, trailing: string): string[] {
  if (words.length === 0) return words;
  const out = [...words];
  if (leading) out[0] = leading + out[0];
  if (trailing) out[out.length - 1] = out[out.length - 1] + trailing;
  return out;
}

/**
 * Mots parlés d'un groupe de trois chiffres à une échelle donnée
 * (0 = unités, 1 = mille, 2 = millions, 3 = milliards), avec les mêmes
 * règles que `cardinal` (« mille » seul pour 1, « un million » pour 1).
 * Un groupe nul ne produit aucun mot : il partage la tranche de son voisin.
 */
function groupWords(value: number, scale: number): string[] {
  if (value === 0) return [];
  if (scale === 0) return under1000(value).split(" ");
  if (scale === 1)
    return value === 1 ? ["mille"] : [...under1000(value).split(" "), "mille"];
  if (scale === 2)
    return value === 1
      ? ["un", "million"]
      : [...under1000(value).split(" "), "millions"];
  if (scale === 3)
    return value === 1
      ? ["un", "milliard"]
      : [...under1000(value).split(" "), "milliards"];
  return [];
}

/** Un groupe de trois chiffres porté par un jeton, avec son échelle. */
interface DigitGroup {
  tokenIndex: number;
  value: number;
  scale: number;
}

interface NumberSpan {
  /** Index du premier jeton du nombre. */
  start: number;
  /** Index après le dernier jeton du nombre. */
  end: number;
  /** Forme brute (« 1 234,5 », « -12 », « 1.234 ») pour les convertisseurs. */
  raw: string;
  /** Groupes de trois chiffres, de gauche à droite. */
  groups: DigitGroup[];
  /** Partie décimale (null si le nombre est entier). */
  frac: number | null;
  /** Nombre négatif (« moins … »). */
  negative: boolean;
  /** Hors portée (> 999 999 999 999) : laissé tel quel. */
  outOfRange: boolean;
}

/**
 * Répartit les mots parlés faisant autorité (`words`, issus de
 * `plainNumberWords` / `currencyWords`) sur les jetons d'une portée, en
 * suivant les groupes de trois chiffres. Le dernier jeton reçoit en plus
 * les mots de la décimale (`fracWords`, vides pour une devise : la devise
 * n'émet pas « virgule »). Si la répartition par groupes ne retombe pas
 * sur le compte de mots attendu, répartition uniforme (chaque jeton reçoit
 * au moins un mot quand c'est possible, sinon il partage la tranche du
 * voisin — voir `emitSpan`).
 */
function distributeSpanWords(
  words: string[],
  tokenIndices: number[],
  groups: DigitGroup[],
  negative: boolean,
  fracWords: string[],
): string[][] {
  const perToken: string[][] = tokenIndices.map(() => []);
  if (tokenIndices.length === 1) {
    perToken[0] = [...words];
    return perToken;
  }
  const groupCounts = groups.map((g) => groupWords(g.value, g.scale).length);
  if (negative) {
    const first = groupCounts.findIndex((c) => c > 0);
    if (first >= 0) groupCounts[first] += 1; // « moins »
  }
  const intTotal = groupCounts.reduce((a, b) => a + b, 0);
  if (intTotal + fracWords.length === words.length) {
    let cursor = 0;
    groups.forEach((g, gi) => {
      const count = groupCounts[gi];
      const slice = words.slice(cursor, cursor + count);
      cursor += count;
      perToken[tokenIndices.indexOf(g.tokenIndex)].push(...slice);
    });
    if (fracWords.length > 0) {
      perToken[perToken.length - 1].push(...fracWords);
    }
    return perToken;
  }
  // Repli : répartition uniforme des mots sur les jetons.
  const n = tokenIndices.length;
  const base = Math.floor(words.length / n);
  let rest = words.length % n;
  let cursor = 0;
  for (let k = 0; k < n; k++) {
    const count = base + (rest > 0 ? 1 : 0);
    if (rest > 0) rest -= 1;
    perToken[k] = words.slice(cursor, cursor + count);
    cursor += count;
  }
  return perToken;
}

/**
 * Tente une date à partir du jeton `i` (« 12 mars 2026 », « 1er mars »).
 * Le jour ne porte pas de ponctuation de fin (la regex historique exigeait
 * un blanc juste après le jour) ; le mois peut porter la ponctuation de fin
 * quand il n'y a pas d'année. Si l'année ne suit pas (ou est mal formée),
 * la date s'arrête au mois — comme la regex historique, dont le groupe
 * année était optionnel.
 */
function tryDateSpan(
  parts: TokenParts[],
  i: number,
): { end: number; spokenPerToken: string[][] } | null {
  const day = parts[i];
  const dayMatch = /^(\d{1,2})(er|ère|re)?$/.exec(day.core);
  if (!dayMatch || day.trailing !== "") return null;
  const monthPart = parts[i + 1];
  if (!monthPart) return null;
  const month = monthPart.core.toLowerCase();
  if (!MONTHS.includes(month)) return null;
  const d = Number(dayMatch[1]);
  const dayWord = d === 1 ? "premier" : (cardinal(d) ?? dayMatch[1]);
  const dayWords = [dayWord];
  if (monthPart.trailing !== "") {
    return { end: i + 2, spokenPerToken: [dayWords, [month]] };
  }
  const yearPart = parts[i + 2];
  const yearMatch = yearPart ? /^(\d{4})$/.exec(yearPart.core) : null;
  if (!yearMatch) {
    return { end: i + 2, spokenPerToken: [dayWords, [month]] };
  }
  const yearWords = cardinal(Number(yearMatch[1]));
  if (yearWords === null) {
    return { end: i + 2, spokenPerToken: [dayWords, [month]] };
  }
  return {
    end: i + 3,
    spokenPerToken: [dayWords, [month], yearWords.split(" ")],
  };
}

/**
 * Consomme un nombre à partir du jeton `i` : nombre seul (« 2026 »,
 * « 12,5 », « 1.234 ») ou groupes de milliers sur plusieurs jetons
 * (« 1 234 567 », « 2 500 »). Renvoie `null` si le jeton n'amorce pas un
 * nombre. Un symbole €/$ en tête (« €12 ») n'amorce pas un nombre : c'est
 * la devise en un jeton, traitée par le convertisseur mono-jeton.
 */
function consumeNumberSpan(parts: TokenParts[], i: number): NumberSpan | null {
  const first = parts[i];
  if (first.core === "" || /[€$]/.test(first.leading)) return null;
  const negative = first.core.startsWith("-");
  const body = negative ? first.core.slice(1) : first.core;

  // Découpe du premier jeton en groupes de trois chiffres (+ décimale).
  let firstGroups: string[] | null = null;
  let frac: string | null = null;
  const dotGroups = /^(\d{1,3}(?:\.\d{3})*)(?:,(\d+))?$/.exec(body);
  if (dotGroups && (body.includes(".") || body.includes(","))) {
    firstGroups = dotGroups[1].split(".");
    frac = dotGroups[2] ?? null;
  } else if (/^\d{1,3}$/.test(body)) {
    firstGroups = [body];
  }

  if (firstGroups === null) {
    // Nombre en un seul jeton, sans groupes (« 2026 », « 12,5 », « 12.5 »).
    if (!WHOLE_NUMBER_RE.test(first.core)) return null;
    const parsed = parseFrenchNumber(first.core);
    if (!parsed) return null;
    const outOfRange = plainNumberWords(first.core) === null;
    return {
      start: i,
      end: i + 1,
      raw: first.core,
      groups: [{ tokenIndex: i, value: parsed.intPart, scale: 0 }],
      frac: parsed.fracPart,
      negative: parsed.negative,
      outOfRange,
    };
  }

  // Groupes de milliers sur les jetons suivants (« 1 234 567 »).
  const digits: Array<{ tokenIndex: number; digits: string }> = firstGroups.map(
    (d) => ({ tokenIndex: i, digits: d }),
  );
  let end = i + 1;
  if (frac === null && first.trailing === "") {
    while (end < parts.length) {
      const p = parts[end];
      if (p.leading !== "" || p.core === "") break;
      const dec = /^(\d{3}),(\d+)$/.exec(p.core);
      if (dec) {
        digits.push({ tokenIndex: end, digits: dec[1] });
        frac = dec[2];
        end += 1;
        break; // Décimale : dernier groupe.
      }
      if (/^\d{3}$/.test(p.core)) {
        digits.push({ tokenIndex: end, digits: p.core });
        end += 1;
        if (p.trailing !== "") break; // Ponctuation : dernier groupe.
        continue;
      }
      break;
    }
  }

  const n = digits.length;
  const outOfRange = n > 4;
  const groups: DigitGroup[] = digits.map((g, j) => ({
    tokenIndex: g.tokenIndex,
    value: Number(g.digits),
    scale: n - 1 - j,
  }));
  const raw =
    (negative ? "-" : "") +
    digits.map((g) => g.digits).join(" ") +
    (frac !== null ? "," + frac : "");
  return {
    start: i,
    end,
    raw,
    groups,
    frac: frac === null ? null : Number(frac),
    negative,
    outOfRange,
  };
}

/** Mots de la décimale d'un nombre (« virgule cinq »), vides si entière. */
function fracWordsFor(num: NumberSpan): string[] {
  if (num.frac === null || num.frac <= 0) return [];
  const w = numberWords(num.frac);
  return w === null ? [] : ["virgule", ...w.split(" ")];
}

/** Rattache la ponctuation d'ouverture / de fin aux mots non vides extrêmes. */
function attachSpanPunct(
  perToken: string[][],
  leading: string,
  trailing: string,
): void {
  if (leading) {
    const first = perToken.find((w) => w.length > 0);
    if (first) first[0] = leading + first[0];
  }
  if (trailing) {
    const last = [...perToken].reverse().find((w) => w.length > 0);
    if (last) last[last.length - 1] = last[last.length - 1] + trailing;
  }
}

/**
 * Convertit un jeton isolé (devise ou pourcentage en un jeton, plage,
 * ordinal, nombre, sigle, ou remplacements en sous-chaîne pour les jetons
 * mal formés comme « 12mars » ou « L'ONU »). Renvoie les mots parlés,
 * ponctuation rattachée. L'ordre suit celui des passes historiques :
 * devise, pourcentage, ordinal, nombre, sigle.
 */
function convertSingleToken(parts: TokenParts[], idx: number): string[] {
  const { token, leading, core, trailing } = parts[idx];
  if (core === "") return [token];

  const leadingSymbol = (leading.match(/[€$]/) || [])[0];
  if (leadingSymbol && parseFrenchNumber(core) !== null) {
    const words = currencyWords(core, leadingSymbol);
    if (words) {
      return attachPunct(words.split(" "), leading.replace(/[€$]/, ""), trailing);
    }
  }
  const firstTrailing = trailing[0] ?? "";
  if (
    (firstTrailing === "€" || firstTrailing === "$") &&
    parseFrenchNumber(core) !== null
  ) {
    const words = currencyWords(core, firstTrailing);
    if (words) {
      return attachPunct(words.split(" "), leading, trailing.slice(1));
    }
  }
  if (firstTrailing === "%" && parseFrenchNumber(core) !== null) {
    const words = plainNumberWords(core);
    if (words) {
      return attachPunct(
        [...words.split(" "), "pour", "cent"],
        leading,
        trailing.slice(1),
      );
    }
  }

  // Plage (« 2026-2027 ») : chaque partie est lue, le trait d'union reste.
  if (core.includes("-") && !core.startsWith("-")) {
    const rangeParts = core.split("-");
    if (
      rangeParts.length >= 2 &&
      rangeParts.every(
        (p) => p !== "" && (ORDINAL_CORE_RE.test(p) || parseFrenchNumber(p) !== null),
      )
    ) {
      const lastIsCurrency =
        firstTrailing === "€" || firstTrailing === "$";
      const lastIsPercent = firstTrailing === "%";
      const converted = rangeParts.map((p, k) => {
        const ord = ORDINAL_CORE_RE.exec(p);
        if (ord) {
          return (
            ordinalWord(Number(ord[1]), ord[2] === "ère" || ord[2] === "re") ?? p
          );
        }
        if (k === rangeParts.length - 1 && lastIsCurrency) {
          return currencyWords(p, firstTrailing) ?? plainNumberWords(p) ?? p;
        }
        if (k === rangeParts.length - 1 && lastIsPercent) {
          const w = plainNumberWords(p);
          return w === null ? p : w + " pour cent";
        }
        return plainNumberWords(p) ?? p;
      });
      const trail =
        lastIsCurrency || lastIsPercent ? trailing.slice(1) : trailing;
      return attachPunct(converted.join("-").split(" "), leading, trail);
    }
  }

  // Ordinal (« 3e », « 1ère »).
  const ord = ORDINAL_CORE_RE.exec(core);
  if (ord) {
    const w = ordinalWord(Number(ord[1]), ord[2] === "ère" || ord[2] === "re");
    if (w) return attachPunct([w], leading, trailing);
  }

  // Nombre (« 12,5 », « 2026 »).
  if (WHOLE_NUMBER_RE.test(core)) {
    const w = plainNumberWords(core);
    if (w) return attachPunct(w.split(" "), leading, trailing);
  }

  // Sigle (« ONU », « SNCF »).
  if (ACRONYMS.includes(core)) {
    return attachPunct(core.split(""), leading, trailing);
  }

  // Repli : remplacements en sous-chaîne (« 12mars », « L'ONU »).
  let spokenCore = core.replace(
    NUMBER_RE,
    (m, raw: string) => plainNumberWords(raw) ?? m,
  );
  spokenCore = spokenCore.replace(ACRONYM_RE, (m) => m.split("").join(" "));
  if (spokenCore !== core) {
    return attachPunct(spokenCore.split(" "), leading, trailing);
  }
  return [token];
}

/**
 * Normalise un texte français pour la synthèse vocale et émet la carte
 * affichage → parlé. `displayText` est le texte affiché (jetons séparés
 * par une espace simple, ponctuation conservée) ; `spokenText` est le
 * texte à envoyer au moteur ; `displayToSpokenMap` donne, pour chaque
 * jeton affiché, sa tranche de jetons parlés. Fonction pure et déterministe.
 *
 * Une entrée vide ou composée uniquement d'espaces est renvoyée telle quelle
 * (carte vide), comme `normalizeFrenchForTts`. Les blancs multiples sont
 * ramenés à une espace simple, comme `cleanTextForTts` en amont de la
 * chaîne TTS.
 */
export function normalizeFrenchForTtsWithMap(text: string): NormalizedTtsText {
  if (text.trim() === "") {
    return { displayText: text, spokenText: text, displayToSpokenMap: [] };
  }

  const displayTokens = text
    .replace(/[\u00A0\u202F]/g, " ")
    .split(/\s+/u)
    .filter(Boolean);
  const parts = displayTokens.map(splitTokenParts);
  const spokenTokensAll: string[] = [];
  const displayToSpokenMap: DisplaySpokenTokenMapping[] = [];

  /**
   * Émet les entrées de la carte pour une portée de jetons. Les tranches
   * vides partagent la tranche voisine non vide (groupes « 000 », partie
   * entière nulle d'une devise) : aucune tranche n'est vide, et la liste
   * plate des jetons parlés ne contient chaque mot qu'une seule fois.
   */
  const emitSpan = (tokenIndices: number[], spokenPerToken: string[][]): void => {
    const flat: string[] = [];
    const slices: Array<{ start: number; end: number } | null> = [];
    for (const words of spokenPerToken) {
      if (words.length === 0) {
        slices.push(null);
        continue;
      }
      slices.push({ start: flat.length, end: flat.length + words.length });
      flat.push(...words);
    }
    if (flat.length === 0) {
      // Aucun mot parlé : chaque jeton se parle tel quel.
      tokenIndices.forEach((tokIdx) => {
        const start = spokenTokensAll.length;
        spokenTokensAll.push(displayTokens[tokIdx]);
        displayToSpokenMap.push({
          displayIndex: tokIdx,
          displayToken: displayTokens[tokIdx],
          spokenStartIndex: start,
          spokenEndIndex: start + 1,
          spokenTokens: [displayTokens[tokIdx]],
          hasPronunciationHint: false,
        });
      });
      return;
    }
    for (let k = 0; k < slices.length; k++) {
      if (slices[k] === null) {
        let n = k - 1;
        while (n >= 0 && slices[n] === null) n--;
        if (n < 0) {
          n = k + 1;
          while (n < slices.length && slices[n] === null) n++;
        }
        slices[k] = slices[n];
      }
    }
    const base = spokenTokensAll.length;
    spokenTokensAll.push(...flat);
    tokenIndices.forEach((tokIdx, k) => {
      const s = slices[k]!;
      const spokenSlice = flat.slice(s.start, s.end);
      displayToSpokenMap.push({
        displayIndex: tokIdx,
        displayToken: displayTokens[tokIdx],
        spokenStartIndex: base + s.start,
        spokenEndIndex: base + s.end,
        spokenTokens: spokenSlice,
        hasPronunciationHint: spokenSlice.join(" ") !== displayTokens[tokIdx],
      });
    });
  };

  const tokenRange = (start: number, end: number): number[] => {
    const out: number[] = [];
    for (let k = start; k < end; k++) out.push(k);
    return out;
  };

  let i = 0;
  while (i < parts.length) {
    // 1. Date : « 12 mars 2026 », « 1er mars ».
    const date = tryDateSpan(parts, i);
    if (date) {
      const tokenIndices = tokenRange(i, date.end);
      attachSpanPunct(
        date.spokenPerToken,
        parts[i].leading,
        parts[date.end - 1].trailing,
      );
      emitSpan(tokenIndices, date.spokenPerToken);
      i = date.end;
      continue;
    }

    // 2. Nombre, éventuellement suivi d'une devise ou d'un pourcentage.
    const num = consumeNumberSpan(parts, i);
    if (num) {
      const tokenIndices = tokenRange(num.start, num.end);
      if (num.outOfRange) {
        emitSpan(
          tokenIndices,
          tokenIndices.map((t) => [displayTokens[t]]),
        );
        i = num.end;
        continue;
      }
      // Symbole de devise / pourcentage : collé au nombre (« 12€ », « 50% »)
      // ou jeton suivant (« 12 € », « 50 % »). Collé, les mots du symbole
      // rejoignent la tranche du dernier jeton du nombre ; séparé, ils ont
      // leur propre entrée dans la carte.
      const lastPart = parts[num.end - 1];
      const lastTrailing = lastPart.trailing;
      const next = parts[num.end];
      let symbol: string | null = null;
      let symbolTrailing = "";
      let symbolSeparate = false;
      if (
        lastTrailing !== "" &&
        (lastTrailing[0] === "€" ||
          lastTrailing[0] === "$" ||
          lastTrailing[0] === "%")
      ) {
        symbol = lastTrailing[0];
        symbolTrailing = lastTrailing.slice(1);
      } else if (
        lastTrailing === "" &&
        next &&
        next.leading === "" &&
        (next.core === "€" || next.core === "$" || next.core === "%")
      ) {
        symbol = next.core;
        symbolTrailing = next.trailing;
        symbolSeparate = true;
      }
      if (symbol === "%") {
        const words = plainNumberWords(num.raw);
        if (words) {
          const numWords = distributeSpanWords(
            words.split(" "),
            tokenIndices,
            num.groups,
            num.negative,
            fracWordsFor(num),
          );
          attachSpanPunct(numWords, parts[num.start].leading, "");
          const pctWords = attachPunct(["pour", "cent"], "", symbolTrailing);
          if (symbolSeparate) {
            emitSpan([...tokenIndices, num.end], [...numWords, pctWords]);
            i = num.end + 1;
          } else {
            numWords[numWords.length - 1].push(...pctWords);
            emitSpan(tokenIndices, numWords);
            i = num.end;
          }
          continue;
        }
        // Pourcentage non convertible : on retombe sur le nombre seul.
      } else if (symbol === "€" || symbol === "$") {
        const words = currencyWords(num.raw, symbol);
        if (words) {
          const all = words.split(" ");
          const parsed = parseFrenchNumber(num.raw);
          const signedInt = parsed
            ? parsed.negative
              ? -parsed.intPart
              : parsed.intPart
            : 0;
          const intCount =
            Math.abs(signedInt) === 0
              ? 0
              : (numberWords(signedInt)?.split(" ").length ?? 0);
          const intWords = all.slice(0, intCount);
          const numWords = distributeSpanWords(
            intWords,
            tokenIndices,
            num.groups,
            num.negative,
            [],
          );
          attachSpanPunct(numWords, parts[num.start].leading, "");
          const symWords = attachPunct(all.slice(intCount), "", symbolTrailing);
          if (symbolSeparate) {
            emitSpan([...tokenIndices, num.end], [...numWords, symWords]);
            i = num.end + 1;
          } else {
            numWords[numWords.length - 1].push(...symWords);
            emitSpan(tokenIndices, numWords);
            i = num.end;
          }
          continue;
        }
        // Devise non convertible : on retombe sur le nombre seul.
      }
      const words = plainNumberWords(num.raw);
      if (words === null) {
        emitSpan(
          tokenIndices,
          tokenIndices.map((t) => [displayTokens[t]]),
        );
      } else {
        const perToken = distributeSpanWords(
          words.split(" "),
          tokenIndices,
          num.groups,
          num.negative,
          fracWordsFor(num),
        );
        attachSpanPunct(
          perToken,
          parts[num.start].leading,
          parts[num.end - 1].trailing,
        );
        emitSpan(tokenIndices, perToken);
      }
      i = num.end;
      continue;
    }

    // 3. Jeton seul (devise / pourcentage en un jeton, plage, ordinal,
    // nombre, sigle, ou texte inchangé).
    emitSpan([i], [convertSingleToken(parts, i)]);
    i += 1;
  }

  return {
    displayText: displayTokens.join(" "),
    spokenText: spokenTokensAll.join(" "),
    displayToSpokenMap,
  };
}

/**
 * Normalise un texte français pour la synthèse vocale : nombres, devises,
 * pourcentages, dates, ordinaux et sigles sont transformés en mots
 * prononçables. Le reste du texte (ponctuation, structure des phrases) est
 * préservé tel quel. Fonction pure et déterministe.
 *
 * Une entrée vide ou composée uniquement d'espaces est renvoyée telle quelle.
 * Les blancs multiples sont ramenés à une espace simple (comme
 * `cleanTextForTts` en amont de la chaîne TTS) ; pour la carte
 * affichage → parlé, voir `normalizeFrenchForTtsWithMap`.
 */
export function normalizeFrenchForTts(text: string): string {
  if (text.trim() === "") return text;
  return normalizeFrenchForTtsWithMap(text).spokenText;
}
