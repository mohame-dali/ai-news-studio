/**
 * AI News Studio — Image de couverture 1080x1920 (P3).
 *
 * Génère l'image de couverture 9:16 (PNG) depuis le navigateur, sans
 * dépendance serveur : le compositeur dessine sur un canvas hors écran
 * (canvas.toBlob) avec les mêmes jetons de titre d'accroche que le rendu
 * (`HookTitleTokens`, résolus côté appelant) — jamais de texte inventé :
 * le titre reprend l'accroche Pass 2 (max 5 mots), la rubrique reprend le
 * format éditorial, la mention IA reprend `aiActDisclosure.text` quand
 * elle existe (jamais de phrase figée).
 *
 * Zone sûre : la grille profil TikTok 3:4 ne montre que 1080x1440
 * (rognage ~240 px haut/bas) et les grilles 1:1 ne montrent que
 * 1080x1080 (rognage 420 px haut/bas). Le titre, le sujet, la rubrique
 * et la mention restent donc dans la zone sûre centrale 1080x1080
 * (x=0, y=420 sur un canvas 1080x1920) ; le fond déborde sur tout
 * le 1080x1920.
 *
 * P0-A : l'export « publié » exige la validation éditoriale. Sans
 * validation, seul l'export brouillon est possible : filigrane
 * « BROUILLON NON CERTIFIÉ » et suffixe `_BROUILLON` (même motif que
 * les MP4 brouillon). `canExportCoverAsPublished` / `resolveCoverExportMode`
 * sont les seuls gardiens, testés au niveau pur (aucun DOM requis).
 *
 * Module feuille : une seule importation, le moteur typographique français
 * (`./frenchTypography`, lui-même sans import) pour l'espacement et
 * l'anti-veuve du titre — aucun aléa (`Math.random()` interdit), aucun
 * accès horloge : le même appel produit toujours les mêmes pixels.
 */

import { applyFrenchSpacing, preventOrphan } from "./frenchTypography";

/** Largeur de l'image de couverture (px). */
export const COVER_FRAME_WIDTH = 1080;
/** Hauteur de l'image de couverture (px). */
export const COVER_FRAME_HEIGHT = 1920;
/** Largeur de la miniature d'aperçu dans la modale (px). */
export const COVER_PREVIEW_WIDTH = 120;
/** Hauteur de la miniature d'aperçu dans la modale (px, ratio 3:4). */
export const COVER_PREVIEW_HEIGHT = 160;
/** Titre de couverture : 2 à 5 mots, jamais plus. */
export const COVER_HEADLINE_MAX_WORDS = 5;
/** Titre de repli quand ni l'accroche ni le titre ne donnent de mot. */
export const COVER_HEADLINE_FALLBACK = "À la une";
/** Filigrane brouillon (même libellé que les MP4 brouillon). */
export const COVER_DRAFT_WATERMARK_LABEL = "BROUILLON NON CERTIFIÉ";

export interface CoverRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Zone sûre centrale : le plus grand carré centré du canvas. Sur un
 * canvas 1080x1920, c'est exactement { x: 0, y: 420, width: 1080,
 * height: 1080 } — lisible à la fois en grille 1:1 (1080x1080 visible)
 * et en grille 3:4 (1080x1440 visible).
 */
export function computeCoverSafeZone(
  width: number = COVER_FRAME_WIDTH,
  height: number = COVER_FRAME_HEIGHT
): CoverRect {
  const side = Math.min(width, height);
  return {
    x: (width - side) / 2,
    y: (height - side) / 2,
    width: side,
    height: side,
  };
}

/**
 * Rectangle visible dans la grille profil TikTok 3:4 : 1080x1440 centré,
 * soit { x: 0, y: 240, width: 1080, height: 1440 } sur 1080x1920.
 * La zone sûre 1080x1080 est entièrement contenue dedans.
 */
export function computeCoverProfileGridRect(
  width: number = COVER_FRAME_WIDTH,
  height: number = COVER_FRAME_HEIGHT
): CoverRect {
  const cropHeight = (width * 4) / 3;
  return {
    x: 0,
    y: (height - cropHeight) / 2,
    width,
    height: cropHeight,
  };
}

/** Vrai si `inner` est entièrement contenu dans `outer` (bords inclus). */
export function isRectInside(outer: CoverRect, inner: CoverRect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

// Découpe sur U+0020 uniquement : ne re-coupe jamais les joints U+202F/U+00A0.
function splitWords(text: string | undefined | null): string[] {
  if (!text) return [];
  return text.split(" ").filter(Boolean);
}

/**
 * Titre de couverture : l'accroche (déjà max 6 mots côté Pass 2) tronquée
 * à 5 mots, sinon les 5 premiers mots du titre, sinon « À la une ».
 * Aucun mot n'est jamais inventé.
 *
 * L'espacement français est appliqué AVANT la troncature : « ! » joint par
 * U+202F compte pour un seul mot, et les joints survivent dans le titre rendu.
 */
export function buildCoverHeadline(
  hookText: string | undefined | null,
  fallbackTitle: string | undefined | null
): string {
  const fromHook = splitWords(applyFrenchSpacing(hookText || ""))
    .slice(0, COVER_HEADLINE_MAX_WORDS)
    .join(" ");
  if (fromHook) return fromHook;
  const fromTitle = splitWords(applyFrenchSpacing(fallbackTitle || ""))
    .slice(0, COVER_HEADLINE_MAX_WORDS)
    .join(" ");
  if (fromTitle) return fromTitle;
  return COVER_HEADLINE_FALLBACK;
}

/**
 * Libellé du badge rubrique, déduit du format éditorial de l'édition.
 * Repli « ACTUALITÉS » pour un format inconnu ou absent.
 */
export function resolveCoverBadgeLabel(broadcastStyle: string | undefined | null): string {
  switch (broadcastStyle) {
    case "ACTU_65S":
      return "ACTUALITÉS";
    case "ONE_MINUTE_BRIEF":
      return "BRIEF ACTU";
    case "EXPLICATION_150S":
      return "EXPLICATION";
    default:
      return "ACTUALITÉS";
  }
}

/** P0-A : seul un projet validé peut exporter sa couverture « publiée ». */
export function canExportCoverAsPublished(isApproved: boolean): boolean {
  return isApproved === true;
}

export type CoverExportMode = "certifie" | "brouillon";

/**
 * P0-A : mode d'export de la couverture. « certifie » exige la validation ;
 * sinon le mode est « brouillon » (filigrane + suffixe `_BROUILLON`),
 * jamais « publié ».
 */
export function resolveCoverExportMode(isApproved: boolean): CoverExportMode {
  return canExportCoverAsPublished(isApproved) ? "certifie" : "brouillon";
}

/**
 * Nom de fichier de la couverture : `<base>-couverture.png` en certifié,
 * `<base>-couverture_BROUILLON.png` en brouillon. La base est assainie
 * (espaces -> tirets, caractères hors lettres/chiffres/tiret/supprimés).
 */
export function buildCoverFilename(
  baseTitle: string | undefined | null,
  mode: CoverExportMode
): string {
  const raw = (baseTitle || "").trim();
  if (!raw) {
    return mode === "brouillon" ? "image-couverture_BROUILLON.png" : "image-couverture.png";
  }
  const slug =
    raw
      .replace(/\s+/g, "-")
      .replace(/[^\p{L}\p{N}_-]+/gu, "")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "") || "image-couverture";
  return mode === "brouillon" ? `${slug}-couverture_BROUILLON.png` : `${slug}-couverture.png`;
}

/**
 * Jetons de style du titre d'accroche (sous-ensemble de `HookTitleTokens`,
 * structurellement compatible : l'appelant passe l'objet résolu par
 * `resolveHookTitleTokens` sans nouvelle importation ici).
 */
export interface CoverFrameTokens {
  fontFamily: string;
  fontWeight: number;
  uppercase: boolean;
  textColor: string;
  bandColor: string;
  accentColor: string;
  fontRatio: number;
  minFontRatio: number;
  maxLines: number;
}

/** Jetons de repli quand l'appelant ne fournit pas de style de preset. */
export const COVER_DEFAULT_TOKENS: CoverFrameTokens = {
  fontFamily: "Arial, Helvetica, sans-serif",
  fontWeight: 800,
  uppercase: true,
  textColor: "#F8FAFC",
  bandColor: "#0F172A",
  accentColor: "#FACC15",
  fontRatio: 0.072,
  minFontRatio: 0.042,
  maxLines: 2,
};

export interface RenderCoverFrameOptions {
  /** Titre de couverture (2 à 5 mots, voir `buildCoverHeadline`). */
  headline: string;
  /** Libellé du badge rubrique (voir `resolveCoverBadgeLabel`). */
  badgeLabel: string;
  /** Mention de transparence IA (article 50) si détectée, sinon null. */
  disclosureText?: string | null;
  /** Jetons de titre d'accroche du preset ; repli `COVER_DEFAULT_TOKENS`. */
  tokens?: CoverFrameTokens;
  /** P0-A : « certifie » ou « brouillon » (filigrane). */
  mode?: CoverExportMode;
  /**
   * Image du sujet (par exemple l'image d'accroche) : recadrée
   * (cover-fit) dans la zone sûre, sous un voile pour la lisibilité.
   * Absente, la couverture reste typographique sur fond uni.
   */
  focalImage?: CanvasImageSource | null;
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

/**
 * Compose la couverture 1080x1920 sur `canvas` (le canvas doit déjà avoir
 * ses dimensions : 1080x1920 pour l'export, n'importe quel ratio sinon —
 * la mise en page se cale sur la zone sûre calculée).
 *
 * Fond uni (déborde sur tout le cadre), sujet éventuel recadré dans la
 * zone sûre, badge rubrique en haut de zone sûre, titre centré, filet
 * d'accent sous le titre, mention IA en bas de zone sûre, filigrane
 * brouillon en mode « brouillon ». Retourne false si le titre est vide
 * ou si le contexte 2D est indisponible ; sinon true.
 */
export function renderCoverFrame(
  canvas: HTMLCanvasElement,
  options: RenderCoverFrameOptions
): boolean {
  // Espacement français + anti-veuve du titre (`applyFrenchSpacing` est
  // idempotent ; `preventOrphan` s'applique une seule fois, ici, au rendu).
  const headline = preventOrphan(applyFrenchSpacing((options.headline || "").trim()));
  if (!headline) return false;
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  const tokens: CoverFrameTokens = options.tokens || COVER_DEFAULT_TOKENS;
  const mode: CoverExportMode = options.mode || "certifie";
  const width = canvas.width;
  const height = canvas.height;
  const safe = computeCoverSafeZone(width, height);
  const centerX = safe.x + safe.width / 2;
  const centerY = safe.y + safe.height / 2;
  const padX = width * 0.04;
  const maxTextWidth = Math.max(40, safe.width - padX * 2);

  // Fond : débordement sur tout le 1080x1920.
  ctx.fillStyle = tokens.bandColor;
  ctx.fillRect(0, 0, width, height);

  // Sujet : recadrage cover-fit strictement dans la zone sûre.
  let focalDrawn = false;
  if (options.focalImage) {
    const img = options.focalImage;
    const imgWidth = (img as { width?: number }).width || 0;
    const imgHeight = (img as { height?: number }).height || 0;
    if (imgWidth > 0 && imgHeight > 0) {
      focalDrawn = true;
      const scale = Math.max(safe.width / imgWidth, safe.height / imgHeight);
      const drawWidth = imgWidth * scale;
      const drawHeight = imgHeight * scale;
      ctx.save();
      ctx.beginPath();
      ctx.rect(safe.x, safe.y, safe.width, safe.height);
      ctx.clip();
      ctx.drawImage(
        img,
        safe.x + (safe.width - drawWidth) / 2,
        safe.y + (safe.height - drawHeight) / 2,
        drawWidth,
        drawHeight
      );
      // Voile déterministe pour la lisibilité du titre sur le sujet.
      const scrim = ctx.createLinearGradient(0, safe.y, 0, safe.y + safe.height);
      scrim.addColorStop(0, "rgba(0, 0, 0, 0.15)");
      scrim.addColorStop(1, "rgba(0, 0, 0, 0.55)");
      ctx.fillStyle = scrim;
      ctx.fillRect(safe.x, safe.y, safe.width, safe.height);
      ctx.restore();
    }
  }

  // Badge rubrique : pilule inversée (texte sur fond `textColor`, libellé
  // en `bandColor`) pour garder le contraste sur tous les presets.
  // Avec un sujet, le voile assombrit la zone : l'encre devient blanche.
  const inkColor = focalDrawn ? "#FFFFFF" : tokens.textColor;
  const inkOnColor = focalDrawn ? "#0F172A" : tokens.bandColor;
  const badgeFont = `800 ${Math.round(width * 0.032)}px ${tokens.fontFamily}`;
  const badgeHeight = Math.round(width * 0.059);
  const badgeLabel = (options.badgeLabel || "").trim() || "ACTUALITÉS";
  drawPill(
    ctx,
    centerX,
    safe.y + width * 0.045,
    badgeHeight,
    tokens.uppercase ? badgeLabel.toUpperCase() : badgeLabel,
    badgeFont,
    inkColor,
    inkOnColor
  );

  // Titre : même logique de repli de taille que la carte titre d'accroche
  // (réduction par pas de 0,92 jusqu'à la taille minimale, max 2 lignes).
  const displayText = tokens.uppercase ? headline.toUpperCase() : headline;
  // Découpe sur U+0020 uniquement : les joints U+202F/U+00A0 restent collés.
  const words = displayText.split(" ").filter(Boolean);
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
  ctx.fillStyle = inkColor;
  ctx.font = `${tokens.fontWeight} ${fontSize}px ${tokens.fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const firstLineCenterY = centerY - blockHeight / 2 + lineHeight / 2;
  lines.forEach((line, idx) => {
    ctx.fillText(line, centerX, firstLineCenterY + idx * lineHeight);
  });

  // Filet d'accent sous le titre.
  const underlineHeight = Math.max(4, width * 0.006);
  const underlineWidth = safe.width * 0.22;
  const underlineY = centerY + blockHeight / 2 + fontSize * 0.35;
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

  // Filigrane brouillon (P0-A) : pilule rouge dans la zone sûre, sous le
  // titre — visible dans les grilles 1:1 et 3:4 comme dans le plein cadre.
  if (mode === "brouillon") {
    const watermarkFont = `800 ${Math.round(width * 0.03)}px ${tokens.fontFamily}`;
    drawPill(
      ctx,
      centerX,
      safe.y + safe.height - width * 0.155,
      Math.round(width * 0.066),
      COVER_DRAFT_WATERMARK_LABEL,
      watermarkFont,
      "#B91C1C",
      "#FFFFFF"
    );
  }

  // Mention de transparence IA (article 50) : texte réel transmis par
  // l'appelant, tronqué à une ligne — jamais de phrase figée ici.
  const disclosure = (options.disclosureText || "").trim();
  if (disclosure) {
    ctx.font = `400 ${Math.round(width * 0.024)}px ${tokens.fontFamily}`;
    ctx.fillStyle = inkColor;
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

/**
 * Dessine l'aperçu 120x160 de la couverture : le recadrage grille 3:4
 * (1080x1440, ce que TikTok affiche dans la grille profil) mis à
 * l'échelle — même ratio, aucune déformation, zone sûre entièrement
 * visible pour vérifier la lisibilité avant téléchargement.
 */
export function drawCoverPreviewInto(
  previewCanvas: HTMLCanvasElement,
  fullCanvas: HTMLCanvasElement
): boolean {
  const ctx = previewCanvas.getContext("2d");
  if (!ctx) return false;
  const src = computeCoverProfileGridRect(fullCanvas.width, fullCanvas.height);
  ctx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
  ctx.drawImage(
    fullCanvas,
    src.x,
    src.y,
    src.width,
    src.height,
    0,
    0,
    previewCanvas.width,
    previewCanvas.height
  );
  return true;
}

/** Convertit un canvas en Blob PNG (promesse ; null si indisponible). */
export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), "image/png");
  });
}

/**
 * Télécharge un canvas en PNG via le motif Blob + ancre (même motif que
 * les autres téléchargements de la modale). Retourne false si le Blob
 * PNG n'a pas pu être produit.
 */
export async function downloadCoverFramePng(
  canvas: HTMLCanvasElement,
  filename: string
): Promise<boolean> {
  const blob = await canvasToPngBlob(canvas);
  if (!blob || blob.size === 0) return false;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  return true;
}
