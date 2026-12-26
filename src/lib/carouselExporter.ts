/**
 * AI News Studio — Carrousel TikTok Photo Mode (P9).
 *
 * Exporte l'édition approuvée en 5 à 8 diapositives PNG (1080x1920 par
 * défaut, 1080x1350 en option) depuis le navigateur, sans dépendance
 * serveur et sans nouvelle dépendance (aucun ZIP : les PNG sont
 * téléchargés un par un, séquentiellement, via `canvas.toBlob`).
 *
 * Le carrousel reprend exactement la même édition approuvée que la
 * vidéo : jamais de texte inventé. Diapositive 1 = accroche (question),
 * diapositives 2 à 6 = un fait vérifié chacune (titre + phrase sourcée
 * + ligne source/date visible), diapositive finale = liste des sources
 * + date + « Suite en vidéo » + mention de transparence (article 50)
 * quand elle existe — le texte de la mention est transmis par
 * l'appelant (calculé par `computeAiActDisclosure`), jamais figé ici.
 *
 * Budget de mots : 15 à 25 mots par diapositive (titre 3 à 6 mots en
 * gras + phrase concise + ligne source/date). Le budget est appliqué
 * par diapositive uniquement : le total du carrousel n'est jamais
 * plafonné (un carrousel de 8 diapositives porte donc jusqu'à 200
 * mots). Un texte trop court n'est jamais complété : on ne rajoute
 * aucun mot pour atteindre 15 mots. La mention IA et le filigrane
 * brouillon sont des éléments de mise en page, hors budget.
 *
 * P0-A : l'export « publié » exige la validation éditoriale. Sans
 * validation, seul l'export brouillon est possible : filigrane
 * « BROUILLON NON CERTIFIÉ » et suffixe `_BROUILLON` (même motif que
 * l'image de couverture P3 et les MP4 brouillon).
 * `canExportCarouselAsPublished` / `resolveCarouselExportMode` sont
 * les seuls gardiens, testés au niveau pur (aucun DOM requis).
 *
 * Module feuille, sans importation à l'exécution autre que les
 * helpers de zone sûre / jetons de `coverFrame` : aucune dépendance,
 * aucun aléa (`Math.random()` interdit), aucun accès horloge — le même
 * appel produit toujours les mêmes diapositives.
 */

import {
  computeCoverSafeZone,
  COVER_DEFAULT_TOKENS,
  COVER_DRAFT_WATERMARK_LABEL,
  type CoverExportMode,
  type CoverFrameTokens,
} from "./coverFrame";

/** Largeur d'une diapositive du carrousel (px). */
export const CAROUSEL_WIDTH = 1080;
/** Hauteur d'une diapositive 9:16 (px). */
export const CAROUSEL_HEIGHT = 1920;
/** Hauteur d'une diapositive 4:5 (px). */
export const CAROUSEL_HEIGHT_4_5 = 1350;
/** Nombre minimal de diapositives du carrousel. */
export const CAROUSEL_MIN_SLIDES = 5;
/** Nombre maximal de diapositives du carrousel. */
export const CAROUSEL_MAX_SLIDES = 8;
/** Nombre minimal de faits vérifiés requis (1 accroche + 3 faits + 1 sources). */
export const CAROUSEL_MIN_FACTS = 3;
/** Nombre maximal de faits repris (1 accroche + 6 faits + 1 sources = 8). */
export const CAROUSEL_MAX_FACTS = 6;
/** Budget de mots minimal par diapositive (cible, jamais complété). */
export const CAROUSEL_SLIDE_MIN_WORDS = 15;
/** Budget de mots maximal par diapositive (titre + phrase + ligne source). */
export const CAROUSEL_SLIDE_MAX_WORDS = 25;
/** Titre de diapositive : 3 à 6 mots en gras. */
export const CAROUSEL_HEADLINE_MIN_WORDS = 3;
export const CAROUSEL_HEADLINE_MAX_WORDS = 6;
/** Titre de repli de la diapositive finale. */
export const CAROUSEL_FINAL_HEADLINE = "Sources et suite";
/** Filigrane brouillon (même libellé que la couverture et les MP4 brouillon). */
export const CAROUSEL_DRAFT_WATERMARK_LABEL = COVER_DRAFT_WATERMARK_LABEL;

/** Formats de diapositive proposés dans la modale d'export. */
export type CarouselFormat = "1080x1920" | "1080x1350";

/** P0-A : mode d'export du carrousel (même motif que la couverture P3). */
export type CarouselExportMode = CoverExportMode;

/** Traitement visuel de la diapositive de fait (libellé affiché, jamais un visuel inventé). */
export type CarouselVisualKind = "visuel" | "graphique" | "document" | "carte";

export type CarouselSlideKind = "accroche" | "fait" | "sources";

/** Un fait vérifié, repris tel quel depuis les faits sourcés de l'édition. */
export interface CarouselFactInput {
  /** Phrase du fait vérifié (texte source, jamais réécrit). */
  fact: string;
  /** Nom de la source du fait (repli : première source de l'édition). */
  source?: string | null;
  /** Date du fait (champ `when` du fait sourcé). */
  date?: string | null;
  /** Traitement visuel de la diapositive (dérivé des champs du fait). */
  visualKind?: CarouselVisualKind;
}

export interface CarouselBuildInput {
  /** Accroche / question de la diapositive 1 (accroche Pass 2 ou première phrase du script). */
  hook: string;
  /** Faits vérifiés de l'édition, dans l'ordre du script. */
  facts: ReadonlyArray<CarouselFactInput>;
  /** Noms des sources de l'édition (liste finale). */
  sources: ReadonlyArray<string>;
  /** Date de l'édition (affichée sur la diapositive finale). */
  date?: string | null;
  /** Libellé du badge rubrique (voir `resolveCoverBadgeLabel`). */
  badgeLabel?: string;
  /** Mention de transparence IA (article 50) si détectée, sinon null. */
  disclosureText?: string | null;
  /** P0-A : validation éditoriale de l'édition. */
  isApproved: boolean;
}

export interface CarouselSlide {
  /** Index 0-based de la diapositive. */
  index: number;
  /** Nombre total de diapositives du carrousel. */
  total: number;
  kind: CarouselSlideKind;
  /** Titre en gras : 3 à 6 mots. */
  headline: string;
  /** Phrase concise (corps de la diapositive). */
  body: string;
  /** Ligne source/date visible (diapositives de fait uniquement). */
  sourceLine: string;
  /** Libellé du badge rubrique. */
  badgeLabel: string;
  /** Traitement visuel (diapositives de fait uniquement). */
  visualKind?: CarouselVisualKind;
  /** Libellé affiché du traitement visuel. */
  visualLabel?: string;
  /** Mention de transparence IA (diapositive finale uniquement). */
  disclosureText?: string | null;
  /** P0-A : « certifie » ou « brouillon » (filigrane). */
  mode: CarouselExportMode;
}

/** Dimensions en pixels d'un format de carrousel. */
export function resolveCarouselDimensions(format: CarouselFormat): {
  width: number;
  height: number;
} {
  if (format === "1080x1350") {
    return { width: CAROUSEL_WIDTH, height: CAROUSEL_HEIGHT_4_5 };
  }
  return { width: CAROUSEL_WIDTH, height: CAROUSEL_HEIGHT };
}

function splitWords(text: string | undefined | null): string[] {
  if (!text) return [];
  return text.split(/\s+/).filter(Boolean);
}

/** Nombre de mots d'un texte (les mots sont séparés par des espaces). */
export function countWords(text: string | undefined | null): number {
  return splitWords(text).length;
}

/** Nombre de mots d'une diapositive (titre + phrase + ligne source). */
export function countSlideWords(slide: CarouselSlide): number {
  return countWords(slide.headline) + countWords(slide.body) + countWords(slide.sourceLine);
}

/**
 * Titre de diapositive : les 3 à 6 premiers mots du texte source.
 * Un texte de moins de 3 mots est repris tel quel (aucun mot inventé).
 */
export function buildCarouselHeadline(text: string | undefined | null): string {
  return splitWords(text).slice(0, CAROUSEL_HEADLINE_MAX_WORDS).join(" ");
}

/**
 * Ajuste le corps d'une diapositive au budget de 15 à 25 mots :
 * le corps est tronqué (par mots entiers, jamais au milieu d'un mot)
 * pour que titre + corps + ligne source ne dépassent pas 25 mots.
 * Un corps trop court n'est jamais complété.
 */
export function fitSlideBody(
  headline: string,
  body: string,
  sourceLine: string
): string {
  const budget =
    CAROUSEL_SLIDE_MAX_WORDS - countWords(headline) - countWords(sourceLine);
  if (budget <= 0) return "";
  return splitWords(body).slice(0, budget).join(" ");
}

/** P0-A : seul un projet validé peut exporter son carrousel « publié ». */
export function canExportCarouselAsPublished(isApproved: boolean): boolean {
  return isApproved === true;
}

/**
 * P0-A : mode d'export du carrousel. « certifie » exige la validation ;
 * sinon le mode est « brouillon » (filigrane + suffixe `_BROUILLON`),
 * jamais « publié ».
 */
export function resolveCarouselExportMode(isApproved: boolean): CarouselExportMode {
  return canExportCarouselAsPublished(isApproved) ? "certifie" : "brouillon";
}

/** Libellé affiché du traitement visuel d'une diapositive de fait. */
export function resolveCarouselVisualLabel(kind: CarouselVisualKind): string {
  switch (kind) {
    case "graphique":
      return "Graphique";
    case "document":
      return "Document";
    case "carte":
      return "Carte";
    default:
      return "Visuel";
  }
}

/**
 * Ligne source/date visible d'une diapositive de fait, à partir des
 * métadonnées réelles du fait. Renvoie "" sans source ni date.
 */
export function buildCarouselSourceLine(
  source: string | undefined | null,
  date: string | undefined | null
): string {
  const cleanSource = (source || "").trim();
  const cleanDate = (date || "").trim();
  if (!cleanSource && !cleanDate) return "";
  if (cleanSource && cleanDate) return `Source : ${cleanSource} — ${cleanDate}`;
  if (cleanSource) return `Source : ${cleanSource}`;
  return cleanDate;
}

/**
 * Nom de fichier d'une diapositive : `<base>-carrousel-01.png` en
 * certifié, `<base>-carrousel-01_BROUILLON.png` en brouillon. Le numéro
 * est 1-based et déterministe. La base est assainie (espaces -> tirets,
 * caractères hors lettres/chiffres/tiret supprimés).
 */
export function buildCarouselFilename(
  baseTitle: string | undefined | null,
  slideIndex: number,
  mode: CarouselExportMode
): string {
  const raw = (baseTitle || "").trim();
  const slug =
    raw
      .replace(/\s+/g, "-")
      .replace(/[^\p{L}\p{N}_-]+/gu, "")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "") || "carrousel";
  const number = String(Math.max(1, Math.floor(slideIndex) + 1)).padStart(2, "0");
  return mode === "brouillon"
    ? `${slug}-carrousel-${number}_BROUILLON.png`
    : `${slug}-carrousel-${number}.png`;
}

/**
 * Légende française copiable du carrousel : accroche, renvoi vers la
 * vidéo, attribution sources/date et, le cas échéant, mention de
 * transparence IA transmise par l'appelant (jamais de phrase figée).
 * Les champs vides sont omis.
 */
export function buildCarouselCaption(input: {
  hook: string;
  sources: ReadonlyArray<string>;
  date?: string | null;
  disclosureText?: string | null;
}): string {
  const lines: string[] = [];
  const hook = (input.hook || "").trim();
  if (hook) lines.push(hook);
  lines.push("Les faits vérifiés, en images. Suite en vidéo.");
  const cleanSources = [...new Set((input.sources || []).map((s) => (s || "").trim()).filter(Boolean))];
  const cleanDate = (input.date || "").trim();
  if (cleanSources.length > 0 || cleanDate) {
    const sourcePart = cleanSources.length > 0 ? `Sources : ${cleanSources.join(", ")}` : "";
    lines.push([sourcePart, cleanDate].filter(Boolean).join(" — "));
  }
  const disclosure = (input.disclosureText || "").trim();
  if (disclosure) lines.push(disclosure);
  return lines.join("\n");
}

function buildFinalSlideBody(
  sources: ReadonlyArray<string>,
  date: string | undefined | null
): string {
  const cleanSources = [...new Set((sources || []).map((s) => (s || "").trim()).filter(Boolean))];
  const cleanDate = (date || "").trim();
  const maxBodyWords = CAROUSEL_SLIDE_MAX_WORDS - countWords(CAROUSEL_FINAL_HEADLINE);
  const dateWords = cleanDate ? countWords(cleanDate) + 1 : 0; // « — » + date
  // « Suite en vidéo. » puis les sources, une par une, tant que le
  // budget de 25 mots (titre compris, libellé « Sources : » inclus)
  // le permet, puis la date.
  let body = "Suite en vidéo.";
  if (cleanSources.length > 0) {
    const joined: string[] = [];
    for (const source of cleanSources) {
      const candidate = `Suite en vidéo. Sources : ${[...joined, source].join(" ")}`;
      if (countWords(candidate) + dateWords > maxBodyWords) break;
      joined.push(source);
    }
    if (joined.length > 0) {
      body = `Suite en vidéo. Sources : ${joined.join(" ")}`;
    }
  }
  if (cleanDate && countWords(`${body} — ${cleanDate}`) <= maxBodyWords) {
    body = `${body} — ${cleanDate}`;
  }
  return body;
}

/**
 * Construit les 5 à 8 diapositives du carrousel depuis l'édition
 * approuvée : 1 accroche + 3 à 6 faits vérifiés + 1 diapositive
 * sources. Renvoie `null` quand le carrousel ne peut pas être construit
 * sans inventer de contenu : moins de 3 faits vérifiés, ou accroche
 * vide. Les faits au-delà de 6 sont ignorés (ordre du script conservé).
 */
export function buildCarouselSlides(input: CarouselBuildInput): CarouselSlide[] | null {
  const hook = (input.hook || "").trim();
  const facts = (input.facts || []).filter((fact) => (fact?.fact || "").trim().length > 0);
  if (!hook || facts.length < CAROUSEL_MIN_FACTS) return null;
  const keptFacts = facts.slice(0, CAROUSEL_MAX_FACTS);
  const total = keptFacts.length + 2;
  const mode = resolveCarouselExportMode(input.isApproved);
  const badgeLabel = (input.badgeLabel || "").trim() || "ACTUALITÉS";
  const disclosureText = (input.disclosureText || "").trim() || null;

  const hookWords = splitWords(hook);
  const hookHeadline = hookWords.slice(0, CAROUSEL_HEADLINE_MAX_WORDS).join(" ");
  const hookBody = fitSlideBody(hookHeadline, hookWords.slice(CAROUSEL_HEADLINE_MAX_WORDS).join(" "), "");
  const slides: CarouselSlide[] = [
    {
      index: 0,
      total,
      kind: "accroche",
      headline: hookHeadline,
      body: hookBody,
      sourceLine: "",
      badgeLabel,
      mode,
    },
  ];

  keptFacts.forEach((factInput, idx) => {
    const factText = (factInput.fact || "").trim();
    const factWords = splitWords(factText);
    const headline = factWords.slice(0, CAROUSEL_HEADLINE_MAX_WORDS).join(" ");
    const sourceLine = buildCarouselSourceLine(
      factInput.source || input.sources[0],
      factInput.date || input.date
    );
    const body = fitSlideBody(
      headline,
      factWords.slice(CAROUSEL_HEADLINE_MAX_WORDS).join(" "),
      sourceLine
    );
    const visualKind: CarouselVisualKind = factInput.visualKind || "visuel";
    slides.push({
      index: idx + 1,
      total,
      kind: "fait",
      headline,
      body,
      sourceLine,
      badgeLabel,
      visualKind,
      visualLabel: resolveCarouselVisualLabel(visualKind),
      mode,
    });
  });

  slides.push({
    index: total - 1,
    total,
    kind: "sources",
    headline: CAROUSEL_FINAL_HEADLINE,
    body: buildFinalSlideBody(input.sources, input.date),
    sourceLine: "",
    badgeLabel,
    disclosureText,
    mode,
  });

  return slides;
}

export interface RenderCarouselSlideOptions {
  /** Jetons de titre d'accroche du preset ; repli `COVER_DEFAULT_TOKENS`. */
  tokens?: CoverFrameTokens;
}

function truncateToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = "…";
  let end = text.length;
  while (end > 0 && ctx.measureText(`${text.slice(0, end)}${ellipsis}`).width > maxWidth) {
    end -= 1;
  }
  return end > 0 ? `${text.slice(0, end)}${ellipsis}` : ellipsis;
}

function drawPill(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  top: number,
  height: number,
  label: string,
  font: string,
  fillColor: string,
  textColor: string
): void {
  ctx.font = font;
  const padX = height * 0.55;
  const pillWidth = ctx.measureText(label).width + padX * 2;
  ctx.fillStyle = fillColor;
  ctx.beginPath();
  ctx.roundRect(centerX - pillWidth / 2, top, pillWidth, height, height / 2);
  ctx.fill();
  ctx.fillStyle = textColor;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, centerX, top + height / 2);
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = splitWords(text);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else if (!current) {
      lines.push(word);
      current = "";
    } else {
      lines.push(current);
      current = word;
      if (lines.length >= maxLines) return lines;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, maxLines);
}

/**
 * Compose une diapositive du carrousel sur `canvas` (le canvas doit
 * déjà avoir ses dimensions : 1080x1920 ou 1080x1350 — la mise en
 * page se cale sur la zone sûre calculée, carré centré lisible en
 * grille 1:1 comme en grille 3:4).
 *
 * Fond uni, badge rubrique en haut de zone sûre, compteur de
 * diapositive, titre en gras centré, filet d'accent, phrase, ligne
 * source/date en bas de zone sûre, mention IA sur la diapositive
 * finale, filigrane brouillon en mode « brouillon ». Retourne false
 * si le titre est vide ou si le contexte 2D est indisponible.
 */
export function renderCarouselSlide(
  canvas: HTMLCanvasElement,
  slide: CarouselSlide,
  options?: RenderCarouselSlideOptions
): boolean {
  const headline = (slide.headline || "").trim();
  if (!headline) return false;
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  const tokens: CoverFrameTokens = options?.tokens || COVER_DEFAULT_TOKENS;
  const width = canvas.width;
  const height = canvas.height;
  const safe = computeCoverSafeZone(width, height);
  const centerX = safe.x + safe.width / 2;
  const centerY = safe.y + safe.height / 2;
  const padX = width * 0.04;
  const maxTextWidth = Math.max(40, safe.width - padX * 2);

  // Fond : débordement sur tout le cadre.
  ctx.fillStyle = tokens.bandColor;
  ctx.fillRect(0, 0, width, height);

  // Badge rubrique en haut de zone sûre.
  const badgeFont = `800 ${Math.round(width * 0.032)}px ${tokens.fontFamily}`;
  const badgeHeight = Math.round(width * 0.059);
  const badgeLabel = (slide.badgeLabel || "").trim() || "ACTUALITÉS";
  drawPill(
    ctx,
    centerX,
    safe.y + width * 0.045,
    badgeHeight,
    tokens.uppercase ? badgeLabel.toUpperCase() : badgeLabel,
    badgeFont,
    tokens.textColor,
    tokens.bandColor
  );

  // Compteur de diapositive, en haut à droite de la zone sûre.
  ctx.font = `700 ${Math.round(width * 0.028)}px ${tokens.fontFamily}`;
  ctx.fillStyle = tokens.textColor;
  ctx.globalAlpha = 0.8;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillText(`${slide.index + 1} / ${slide.total}`, safe.x + safe.width - padX, safe.y + width * 0.075);
  ctx.globalAlpha = 1;
  ctx.textAlign = "center";

  // Pilule du traitement visuel (diapositives de fait uniquement).
  let contentTop = safe.y + width * 0.14;
  if (slide.kind === "fait" && slide.visualLabel) {
    const visualFont = `700 ${Math.round(width * 0.026)}px ${tokens.fontFamily}`;
    drawPill(
      ctx,
      centerX,
      contentTop,
      Math.round(width * 0.052),
      slide.visualLabel,
      visualFont,
      tokens.accentColor,
      tokens.bandColor
    );
    contentTop += width * 0.075;
  }

  // Titre en gras : réduction par pas de 0,92 jusqu'à la taille
  // minimale, 2 lignes maximum (même logique que la couverture P3).
  const displayText = tokens.uppercase ? headline.toUpperCase() : headline;
  const words = displayText.split(/\s+/).filter(Boolean);
  const baseFontSize = Math.min(width * tokens.fontRatio, height * 0.085);
  const minFontSize = Math.max(12, width * tokens.minFontRatio);
  const wrapLines = (fontSize: number): string[] | null => {
    ctx.font = `${tokens.fontWeight} ${fontSize}px ${tokens.fontFamily}`;
    const lines: string[] = [];
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxTextWidth) {
        current = candidate;
      } else if (!current) {
        return null;
      } else {
        lines.push(current);
        current = word;
        if (lines.length >= tokens.maxLines) return null;
      }
    }
    if (current) lines.push(current);
    return lines.length > 0 && lines.length <= tokens.maxLines ? lines : null;
  };
  let fontSize = baseFontSize;
  let lines = wrapLines(fontSize);
  while (!lines && fontSize > minFontSize) {
    fontSize = Math.max(minFontSize, fontSize * 0.92);
    lines = wrapLines(fontSize);
  }
  if (!lines) return false;

  const lineHeight = fontSize * 1.15;
  const blockHeight = lines.length * lineHeight;
  const titleCenterY = contentTop + (centerY - contentTop) / 2 - blockHeight / 2 + lineHeight / 2;
  ctx.fillStyle = tokens.textColor;
  ctx.font = `${tokens.fontWeight} ${fontSize}px ${tokens.fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  lines.forEach((line, idx) => {
    ctx.fillText(line, centerX, titleCenterY + idx * lineHeight);
  });

  // Filet d'accent sous le titre.
  const underlineHeight = Math.max(4, width * 0.006);
  const underlineWidth = safe.width * 0.22;
  const underlineY = titleCenterY + blockHeight / 2 + fontSize * 0.3;
  ctx.fillStyle = tokens.accentColor;
  ctx.beginPath();
  ctx.roundRect(
    centerX - underlineWidth / 2,
    underlineY,
    underlineWidth,
    underlineHeight,
    underlineHeight / 2
  );
  ctx.fill();

  // Phrase concise sous le titre.
  const body = (slide.body || "").trim();
  if (body) {
    const bodyFontSize = Math.round(width * 0.038);
    ctx.font = `400 ${bodyFontSize}px ${tokens.fontFamily}`;
    const bodyLines = wrapText(ctx, body, maxTextWidth, 6);
    const bodyLineHeight = bodyFontSize * 1.35;
    const bodyStartY = underlineY + underlineHeight + bodyFontSize * 1.1;
    ctx.fillStyle = tokens.textColor;
    bodyLines.forEach((line, idx) => {
      ctx.fillText(line, centerX, bodyStartY + idx * bodyLineHeight + bodyLineHeight / 2);
    });
  }

  // Filigrane brouillon (P0-A) : pilule rouge dans la zone sûre.
  if (slide.mode === "brouillon") {
    const watermarkFont = `800 ${Math.round(width * 0.03)}px ${tokens.fontFamily}`;
    drawPill(
      ctx,
      centerX,
      safe.y + safe.height - width * 0.155,
      Math.round(width * 0.066),
      CAROUSEL_DRAFT_WATERMARK_LABEL,
      watermarkFont,
      "#B91C1C",
      "#FFFFFF"
    );
  }

  // Ligne source/date visible (diapositives de fait).
  const sourceLine = (slide.sourceLine || "").trim();
  if (sourceLine) {
    ctx.font = `400 ${Math.round(width * 0.026)}px ${tokens.fontFamily}`;
    ctx.fillStyle = tokens.textColor;
    ctx.globalAlpha = 0.85;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      truncateToWidth(ctx, sourceLine, maxTextWidth),
      centerX,
      safe.y + safe.height - width * 0.075
    );
    ctx.globalAlpha = 1;
  }

  // Mention de transparence IA (article 50) : texte réel transmis par
  // l'appelant, tronqué à une ligne — jamais de phrase figée ici.
  const disclosure = (slide.disclosureText || "").trim();
  if (disclosure) {
    ctx.font = `400 ${Math.round(width * 0.024)}px ${tokens.fontFamily}`;
    ctx.fillStyle = tokens.textColor;
    ctx.globalAlpha = 0.85;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      truncateToWidth(ctx, disclosure, maxTextWidth),
      centerX,
      safe.y + safe.height - width * 0.045
    );
    ctx.globalAlpha = 1;
  }

  return true;
}
