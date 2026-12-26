/**
 * AI News Studio — Moteur typographique français (module feuille, sans import).
 *
 * Salle blanche : règles implémentées uniquement à partir de la
 * spécification polytypo 1.33.1 et de la pratique typographique française
 * générale — espace fine insécable U+202F devant `; ! ?`, espace insécable
 * U+00A0 devant `:` et à l'intérieur des guillemets `« »`. Aucune table
 * ni aucun texte repris du Lexique de l'Imprimerie nationale.
 *
 * Ce module est volontairement une feuille sans dépendance : il ne mesure
 * rien lui-même, il reçoit une fonction de mesure (`measure`) fournie par
 * l'appelant (p. ex. `ctx.measureText(...).width` côté canvas). Il n'est
 * branché sur aucun moteur de rendu (le branchement est une étape
 * ultérieure) : `kineticTypography.ts` continuera d'appeler ses propres
 * fonctions tant que le câblage n'est pas fait.
 */

/** Espace fine insécable, devant `; ! ?`. */
export const FRENCH_NARROW_NBSP = '\u202F';
/** Espace insécable, devant `:` et dans `« »`. */
export const FRENCH_NBSP = '\u00A0';

/** Mesure de largeur d'une chaîne (pixels canvas ou nombre de caractères). */
export type TextMeasure = (text: string) => number;

const SPACES_RE = '[ \t\u00A0\u202F]';
const PUNCT_BEFORE_RE = new RegExp(`(${SPACES_RE}*)([;:!?])`, 'gu');
const GUILLEMET_OPEN_RE = new RegExp(`«${SPACES_RE}*(?![»\\s])`, 'gu');

/**
 * Applique l'espacement français strict à un texte :
 * - U+202F devant `;`, `!` et `?` ;
 * - U+00A0 devant `:` et après `«` / avant `»`.
 *
 * Idempotent : appliquer deux fois donne le même résultat qu'une fois.
 * Ne touche pas aux `:` d'une heure (`12:30`), d'une URL (`https://…`),
 * d'un séparateur de données entre chiffres (`1;2`), ni à un signe déjà
 * précédé d'un autre signe de ponctuation (`?!`, `… !` conservé tel quel
 * entre les deux signes).
 */
export function applyFrenchSpacing(text: string): string {
  let out = text.replace(
    PUNCT_BEFORE_RE,
    (match, spaces: string, punct: string, offset: number, whole: string) => {
      const prev = offset > 0 ? whole[offset - 1] : '';
      const next = whole[offset + match.length] ?? '';
      if (offset === 0) return match;
      if (/[;:!?«»]/.test(prev)) return match;
      if (punct === ':' && /[0-9]/.test(prev) && /[0-9]/.test(next)) return match;
      if (punct === ':' && next === '/') return match;
      if (punct === ';' && /[0-9]/.test(prev) && /[0-9]/.test(next)) return match;
      return (punct === ':' ? FRENCH_NBSP : FRENCH_NARROW_NBSP) + punct;
    },
  );
  out = out.replace(GUILLEMET_OPEN_RE, `«${FRENCH_NBSP}`);
  out = out.replace(
    new RegExp(`${SPACES_RE}*»`, 'gu'),
    (match, offset: number, whole: string) => {
      const prev = offset > 0 ? whole[offset - 1] : '';
      if (offset === 0 || prev === '«') return match;
      return `${FRENCH_NBSP}»`;
    },
  );
  return out;
}

/**
 * Inverse de `applyFrenchSpacing` pour la mesure : remplace les espaces
 * insécables françaises par des espaces ordinaires (comptage de caractères,
 * recherche). Ne retire rien d'autre.
 */
export function stripFrenchSpacing(text: string): string {
  return text.replace(/[\u00A0\u202F]/gu, ' ');
}

/**
 * Découpe des mots en lignes équilibrées (moindres carrés des blancs de fin
 * de ligne, dernière ligne libre — variante simple de Knuth-Plass sans
 * césure). Chaque ligne tient dans `maxWidth` sauf un mot isolé plus large
 * que `maxWidth`, qui déborde seul sur sa ligne. Si `maxLines` est atteint,
 * le surplus est fusionné dans la dernière ligne (repli glouton).
 */
export function balanceLines(
  words: readonly string[],
  maxWidth: number,
  measure: TextMeasure,
  maxLines: number = Number.POSITIVE_INFINITY,
): string[] {
  const n = words.length;
  if (n === 0) return [];
  const widths = words.map((w) => measure(w));
  const spaceW = measure(' ');
  const lineWidth = (i: number, j: number): number => {
    let w = 0;
    for (let k = i; k < j; k++) w += widths[k] + (k > i ? spaceW : 0);
    return w;
  };
  const greedy = (): string[] => {
    const lines: string[] = [];
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (current && measure(candidate) > maxWidth) {
        lines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    if (current) lines.push(current);
    return lines;
  };

  const maxK = Math.min(maxLines, n);
  const inf = Number.POSITIVE_INFINITY;
  const dp: number[][] = Array.from({ length: maxK + 1 }, () =>
    Array.from({ length: n + 1 }, () => inf),
  );
  const parent: number[][] = Array.from({ length: maxK + 1 }, () =>
    Array.from({ length: n + 1 }, () => -1),
  );
  dp[0][0] = 0;
  for (let k = 1; k <= maxK; k++) {
    for (let j = 1; j <= n; j++) {
      for (let i = k - 1; i < j; i++) {
        if (dp[k - 1][i] === inf) continue;
        const w = lineWidth(i, j);
        if (w > maxWidth && j - i > 1) continue;
        const isLast = j === n;
        const slack = Math.max(0, maxWidth - w);
        const cost = isLast ? 0 : slack * slack;
        const total = dp[k - 1][i] + cost;
        if (total < dp[k][j]) {
          dp[k][j] = total;
          parent[k][j] = i;
        }
      }
    }
  }
  for (let k = 1; k <= maxK; k++) {
    if (dp[k][n] === inf) continue;
    const linesOut: string[] = [];
    let j = n;
    for (let kk = k; kk >= 1; kk--) {
      const i = parent[kk][j];
      linesOut.unshift(words.slice(i, j).join(' '));
      j = i;
    }
    return linesOut;
  }
  // Aucun découpage ne tient dans maxLines : repli glouton fusionné.
  const g = greedy();
  if (g.length <= maxLines) return g;
  return [...g.slice(0, maxLines - 1), g.slice(maxLines - 1).join(' ')];
}

/**
 * Titre équilibré : découpe le texte en mots puis applique `balanceLines`.
 * Par défaut au plus 2 lignes (titres Vox / bandeaux).
 */
export function wrapBalancedHeadline(
  text: string,
  maxWidth: number,
  measure: TextMeasure,
  maxLines: number = 2,
): string[] {
  // Découpe sur U+0020 uniquement : ne re-coupe jamais les joints U+202F/U+00A0.
  const words = text.trim().split(/ +/u).filter(Boolean);
  return balanceLines(words, maxWidth, measure, maxLines);
}

/**
 * Anti-veuve avant découpe : joint les deux derniers mots par une espace
 * insécable, pour qu'ils ne se séparent jamais sur deux lignes (la dernière
 * ligne d'un titre contient alors toujours au moins deux mots). N'agit que
 * si le moteur de découpe respecte l'insécable (voir plan de câblage).
 */
export function preventOrphan(text: string): string {
  // Découpe sur U+0020 uniquement : ne re-coupe jamais les joints U+202F/U+00A0.
  const words = text.trim().split(/ +/u).filter(Boolean);
  if (words.length < 2) return text;
  // Idempotence : si le dernier mot est déjà joint au précédent par une
  // espace insécable — application précédente, ou espacement français déjà
  // présent (« Titre : », « 12 300 », « « oui » ») — on ne recolle rien :
  // sinon chaque application mangerait un espace de plus vers la gauche
  // (« Le grand voyage » -> « Le grand\u00A0voyage » -> « Le\u00A0grand\u00A0voyage »).
  // On renvoie les mots renormalisés (espaces simples) pour que la sortie
  // soit un point fixe : appliquer deux fois donne le même résultat qu'une fois.
  const last = words[words.length - 1];
  if (last.includes(FRENCH_NBSP)) return words.join(' ');
  return [...words.slice(0, -2), words.slice(-2).join(FRENCH_NBSP)].join(' ');
}

/**
 * Anti-veuve après découpe : si la dernière ligne compte moins de
 * `minLastLineWords` mots, déplace des mots de la ligne précédente vers
 * elle. Best-effort : la ligne peut déborder de sa largeur cible, c'est à
 * l'appelant de vérifier (ou d'appliquer `preventOrphan` avant découpe).
 */
export function fixOrphanLines(
  lines: readonly string[],
  minLastLineWords: number = 2,
): string[] {
  if (lines.length < 2) return [...lines];
  const out = lines.map((l) => l);
  while (out.length >= 2) {
    const lastWords = out[out.length - 1].trim().split(/ +/u).filter(Boolean); // U+0020 uniquement.
    if (lastWords.length >= minLastLineWords) break;
    const prevWords = out[out.length - 2].trim().split(/ +/u).filter(Boolean); // U+0020 uniquement.
    if (prevWords.length <= 1) break;
    const moved = prevWords.pop() as string;
    out[out.length - 2] = prevWords.join(' ');
    out[out.length - 1] = `${moved} ${out[out.length - 1].trim()}`.trim();
  }
  return out.filter((l) => l.trim().length > 0);
}

/**
 * Marges optiques de base pour un bloc de texte (heuristique en `em`,
 * indépendante de la police) : le haut dépasse légèrement la hauteur
 * d'x, le bas compense la ligne de base, les côtés évitent que les
 * capitales ne touchent le bord.
 */
export function opticalPaddingFor(fontSizePx: number): {
  topPx: number;
  bottomPx: number;
  leftPx: number;
  rightPx: number;
} {
  const round2 = (v: number): number => Math.round(v * 100) / 100;
  return {
    topPx: round2(fontSizePx * 0.12),
    bottomPx: round2(fontSizePx * 0.08),
    leftPx: round2(fontSizePx * 0.06),
    rightPx: round2(fontSizePx * 0.06),
  };
}

/**
 * Ponctuation suspendue : une ligne qui commence par `«`, `“`, `(` ou `"`
 * (ou finit par `»`, `”`, `.`, `,`) peut déborder dans la marge d'une
 * fraction d'`em` sans casser l'alignement visuel. Valeurs négatives =
 * débordement autorisé vers la marge.
 */
export function opticalEdgeAdjustments(
  line: string,
  fontSizePx: number,
): { leftPx: number; rightPx: number } {
  const round2 = (v: number): number => Math.round(v * 100) / 100;
  let leftPx = 0;
  let rightPx = 0;
  const first = line.trimStart()[0] ?? '';
  const last = line.trimEnd().slice(-1) ?? '';
  if (first === '«' || first === '“') leftPx = -0.1 * fontSizePx;
  else if (first === '(' || first === '"' || first === '‘') leftPx = -0.05 * fontSizePx;
  if (last === '»' || last === '”') rightPx = -0.08 * fontSizePx;
  else if (last === '.' || last === ',') rightPx = -0.05 * fontSizePx;
  return { leftPx: round2(leftPx), rightPx: round2(rightPx) };
}
