/**
 * Fichier de provenance — sidecar JSON lisible par machine (P11).
 *
 * `provenance.json` accompagne les exports MP4 / JSON projet depuis la
 * modale de téléchargement : il décrit l'édition exportée (identifiant,
 * horodatage), l'état de la relecture humaine P0-A, la provenance de
 * chaque segment, la voix de synthèse utilisée et la mention de
 * transparence article 50 calculée par `computeAiActDisclosure`.
 *
 * Ce fichier est un sidecar local NON SIGNÉ : `c2paSigned` vaut toujours
 * `false` et aucune signature cryptographique C2PA n'est appliquée ni
 * revendiquée, ni dans le JSON, ni dans l'interface, ni dans ce module.
 * Les valeurs proviennent uniquement des métadonnées réelles du projet ;
 * aucun champ n'est inventé : une information absente vaut `null`.
 *
 * Le manifeste porte aussi, en option, des entrées de vérification des
 * faits au format ClaimReview (schema.org, JSON-LD) et des champs IPTC
 * Video Metadata Hub (sujets médias, type de source numérique) — voir
 * `ProvenanceClaimReview` et `ProvenanceIptc`. Ces champs décrivent le
 * contenu, ils ne signent rien : `c2paSigned` reste `false`.
 *
 * Aucune dépendance d'exécution, aucun `Math.random` (P0-C) : la
 * construction est déterministe.
 */
import type { AiActDisclosure } from "./aiActDisclosure";
import type { SegmentMediaRightsEvaluation } from "./renderedMedia";
import type { EditorialStatus } from "@/types";

export const PROVENANCE_SCHEMA_VERSION = 2;
export const PROVENANCE_FORMAT = "ai-news-studio-provenance";

/** Moteurs TTS connus de l'atelier (voir `src/services/ttsService.ts`). */
export type ProvenanceTtsEngine = "msedge-tts" | "kokoro" | "piper";

/**
 * Type de provenance d'un segment, pour l'interopérabilité aval.
 * Règle de correspondance (à partir de l'évaluation des droits médias) :
 * - `isAiReconstruction` -> "AI_RECONSTRUCTION" ;
 * - média de type carte (`map`, `offline-map`, `graphic-map`) -> "MAP" ;
 * - visuel graphique dérivé du script (`graphic-*` : nombre/compteur,
 *   citation, automatique) -> "CHART" ;
 * - tout le reste (média d'archive sourcé ou visuel éditorial interne)
 *   -> "ARCHIVAL" ; le champ `source` permet de distinguer un média
 *   externe ("Production interne" sinon).
 */
export type ProvenanceAssetType = "ARCHIVAL" | "AI_RECONSTRUCTION" | "MAP" | "CHART";

export interface ProvenanceSegment {
  /** Type de source numérique IPTC du segment, `null` quand il est inconnu (archive). */
  digitalSourceType: ProvenanceDigitalSourceType | null;
  segmentId: string;
  storyId: string;
  segmentIndex: number;
  globalSegmentIndex: number;
  segmentTitle: string;
  source: string;
  /** Date de l'actif (`publishedAt`, `capturedAt` ou `retrievedAt`), `null` si inconnue. */
  date: string | null;
  type: ProvenanceAssetType;
  isAiReconstruction: boolean;
  mediaType: string;
  assetId: string | null;
  license: string | null;
}

export interface ProvenanceApproval {
  storyId: string;
  approvedBy: string;
  approvedAt: string;
}

export interface ProvenanceReviewInput {
  status: EditorialStatus;
  canExport: boolean;
  approvedCount: number;
  totalCount: number;
  /** Relectures P0-A enregistrées, une par sujet validé (vide si aucune). */
  approvals: ReadonlyArray<ProvenanceApproval>;
}

export interface ProvenanceReview {
  status: EditorialStatus;
  canExport: boolean;
  approved: boolean;
  approvedCount: number;
  totalCount: number;
  /** Libellé de la personne ayant validé, `null` si aucune relecture enregistrée. */
  approvedBy: string | null;
  approvedAt: string | null;
  approvals: ProvenanceApproval[];
}

export interface ProvenanceTts {
  engine: ProvenanceTtsEngine | null;
  voice: string | null;
}

export interface ProvenanceManifestInput {
  editionId: string;
  title?: string | null;
  exportedAt?: string;
  review: ProvenanceReviewInput;
  segments: ReadonlyArray<SegmentMediaRightsEvaluation>;
  tts: ProvenanceTts;
  /** Mention déjà calculée par `computeAiActDisclosure` (jamais recopiée à la main). */
  aiActDisclosure: AiActDisclosure;
  /**
   * Affirmations vérifiées (ClaimReview) ; vide par défaut. Aucune source
   * d'affirmations n'est branchée aujourd'hui : l'appelant ne fournit que
   * des affirmations réelles, jamais inventées.
   */
  claims?: ReadonlyArray<ProvenanceClaimReviewInput>;
  /** Champs IPTC Video Metadata Hub (sujets médias, type de source) ; vide par défaut. */
  iptc?: ProvenanceIptcInput;
}

export interface ProvenanceManifest {
  schemaVersion: number;
  format: string;
  generator: string;
  editionId: string;
  title: string | null;
  exportedAt: string;
  /** Toujours `false` : sidecar local non signé, sans signature C2PA. */
  c2paSigned: false;
  signature: {
    signed: false;
    method: null;
    note: string;
  };
  review: ProvenanceReview;
  tts: ProvenanceTts;
  aiActDisclosure: AiActDisclosure;
  /** Entrées de vérification des faits (ClaimReview, schema.org) ; vide si aucune. */
  claimReviews: ProvenanceClaimReview[];
  /** Champs IPTC Video Metadata Hub (sujets médias, type de source de l'édition). */
  iptc: ProvenanceIptc;
  segments: ProvenanceSegment[];
  counts: {
    totalSegments: number;
    aiReconstructionCount: number;
    mapCount: number;
    chartCount: number;
    archivalCount: number;
  };
}

/**
 * Vérification des faits — entrées ClaimReview (schema.org, JSON-LD).
 *
 * Chaque entrée décrit une affirmation vérifiée : son texte (`claim`),
 * la personne ou l'organisation qui l'a émise (`claimant`), son
 * évaluation (`reviewRating`), la date de la vérification (`date`) et
 * l'URL source (`sourceUrl`). L'échelle d'évaluation reprend les
 * valeurs schema.org sur 5 points (`bestRating` 5, `worstRating` 1) avec
 * un libellé français (`alternateName`) ; `unverified` n'émet aucune
 * note — on n'invente pas d'évaluation. Une affirmation vide est
 * ignorée ; une information absente vaut `null`.
 *
 * Ces entrées sont de la provenance interne, pas une signature : elles
 * ne changent rien à `c2paSigned` (toujours `false`).
 */
export type ProvenanceClaimRatingValue =
  | "true"
  | "mostly-true"
  | "mixture"
  | "mostly-false"
  | "false"
  | "unverified";

/** Libellés français d'évaluation ClaimReview. */
export const PROVENANCE_CLAIM_RATING_LABELS: Record<
  Exclude<ProvenanceClaimRatingValue, "unverified">,
  string
> = {
  true: "Vrai",
  "mostly-true": "Plutôt vrai",
  mixture: "Partiellement vrai",
  "mostly-false": "Plutôt faux",
  false: "Faux",
};

/** Notes schema.org correspondantes (`bestRating` 5, `worstRating` 1). */
export const PROVENANCE_CLAIM_RATING_VALUES: Record<
  Exclude<ProvenanceClaimRatingValue, "unverified">,
  number
> = {
  true: 5,
  "mostly-true": 4,
  mixture: 3,
  "mostly-false": 2,
  false: 1,
};

export interface ProvenanceClaimReviewInput {
  /** Texte de l'affirmation vérifiée (obligatoire ; une entrée vide est ignorée). */
  claim: string;
  /** Personne ou organisation à l'origine de l'affirmation, `null` si inconnue. */
  claimant?: string | null;
  /** Évaluation ; `unverified` (ou absente) => aucune note émise. */
  rating?: ProvenanceClaimRatingValue | null;
  /** Libellé d'évaluation personnalisé (sinon libellé français par défaut). */
  ratingLabel?: string | null;
  /** Date de la vérification (ISO), `null` si inconnue. */
  date?: string | null;
  /** URL source de l'affirmation, `null` si inconnue. */
  sourceUrl?: string | null;
  /** Organisation ayant vérifié l'affirmation, `null` si inconnue. */
  reviewer?: string | null;
}

export interface ProvenanceClaimReview {
  "@context": "https://schema.org";
  "@type": "ClaimReview";
  claimReviewed: string;
  author: { "@type": "Organization"; name: string } | null;
  reviewRating: {
    "@type": "Rating";
    ratingValue: number;
    bestRating: number;
    worstRating: number;
    alternateName: string;
  } | null;
  datePublished: string | null;
  url: string | null;
  itemReviewed: {
    "@type": "Claim";
    author: { "@type": "Organization"; name: string } | null;
    datePublished: string | null;
    appearance: string | null;
  };
}

/**
 * Champs IPTC Video Metadata Hub (recommandation 1.7, 16 octobre 2025).
 *
 * - Sujets médias : termes du vocabulaire contrôlé IPTC Media Topics,
 *   identifiés par leur URI canonique
 *   `http://cv.iptc.org/newscodes/mediatopic/<code>` (QCode
 *   `medtop:<code>`, ex. `medtop:11000000` « politics and government »).
 *   Dans le Hub, les sujets relèvent de « CV Term About the Content »
 *   (propriété JSON PVMD `aboutCvTerms`, XMP `Iptc4xmpExt:AboutCvTerm`) ;
 *   ce sidecar les expose sous `iptc.mediaTopics` avec leur URI.
 * - Type de source numérique : propriété JSON PVMD `digitalSourceType`
 *   (XMP `Iptc4xmpExt:DigitalSourceType`), valeur = URI complète du
 *   vocabulaire `http://cv.iptc.org/newscodes/digitalsourcetype/<code>`
 *   (version du 23 octobre 2024 ; termes retirés `minorHumanEdits`,
 *   `digitalArt` et `softwareImage` exclus).
 *
 * Ces champs décrivent le contenu, ils ne signent rien : `c2paSigned`
 * reste `false`.
 */
export const IPTC_MEDIA_TOPIC_BASE_URI =
  "http://cv.iptc.org/newscodes/mediatopic/";
export const IPTC_DIGITAL_SOURCE_TYPE_BASE_URI =
  "http://cv.iptc.org/newscodes/digitalsourcetype/";

/**
 * Type de source numérique IPTC (vocabulaire du 23 octobre 2024).
 * Seuls les termes en vigueur sont acceptés ; la dérivation automatique
 * n'émet que `trainedAlgorithmicMedia` (reconstruction IA) et
 * `algorithmicMedia` (carte / graphique rendus par le studio).
 */
export type ProvenanceDigitalSourceType =
  | "digitalCapture"
  | "computationalCapture"
  | "negativeFilm"
  | "positiveFilm"
  | "print"
  | "screenCapture"
  | "humanEdits"
  | "algorithmicallyEnhanced"
  | "digitalCreation"
  | "algorithmicMedia"
  | "trainedAlgorithmicMedia"
  | "compositeWithTrainedAlgorithmicMedia";

export interface ProvenanceDigitalSourceTypeTerm {
  code: ProvenanceDigitalSourceType;
  /** URI canonique `http://cv.iptc.org/newscodes/digitalsourcetype/<code>`. */
  uri: string;
}

export interface ProvenanceIptcMediaTopicInput {
  /** Code Media Topic à 8 chiffres (ex. `11000000`) ou URI complète. */
  code?: string | null;
  uri?: string | null;
  /** Nom du sujet en anglais (tel que publié par l'IPTC), `null` si inconnu. */
  name?: string | null;
}

export interface ProvenanceIptcMediaTopic {
  /** QCode IPTC (`medtop:<code>`), `null` si l'entrée ne fournit qu'une URI. */
  code: string | null;
  /** Nom du sujet, `null` si inconnu. */
  name: string | null;
  /** URI canonique `http://cv.iptc.org/newscodes/mediatopic/<code>`. */
  uri: string;
}

export interface ProvenanceIptcInput {
  mediaTopics?: ReadonlyArray<ProvenanceIptcMediaTopicInput>;
  /**
   * Surcharge explicite du type de source de l'édition ; sinon résumé
   * dérivé des segments (`null` quand ils sont hétérogènes).
   */
  digitalSourceType?: ProvenanceDigitalSourceType | null;
}

export interface ProvenanceIptc {
  mediaTopics: ProvenanceIptcMediaTopic[];
  /**
   * Type de source de l'édition, `null` quand les segments sont
   * hétérogènes (le détail figure alors sur chaque segment).
   */
  digitalSourceType: ProvenanceDigitalSourceTypeTerm | null;
}

/**
 * Type de provenance d'un segment à partir de son évaluation des droits
 * médias. Ne lit que les champs réels de `SegmentMediaRightsEvaluation`
 * (`isAiReconstruction`, `mediaType`) ; aucun champ inventé.
 */
export function resolveSegmentProvenanceType(
  segment: Pick<SegmentMediaRightsEvaluation, "isAiReconstruction" | "mediaType">
): ProvenanceAssetType {
  if (segment.isAiReconstruction === true) return "AI_RECONSTRUCTION";
  const mediaType = (segment.mediaType || "").toLowerCase();
  if (mediaType === "map" || mediaType === "offline-map" || mediaType === "graphic-map") {
    return "MAP";
  }
  if (mediaType.startsWith("graphic-")) return "CHART";
  return "ARCHIVAL";
}

/**
 * Date de l'actif rendu du segment : `publishedAt`, puis `capturedAt`,
 * puis `retrievedAt` (champs réels de l'actif média). `null` quand
 * l'actif est absent (carte interne, carte éditoriale) ou sans date.
 */
export function resolveSegmentProvenanceDate(
  segment: Pick<SegmentMediaRightsEvaluation, "renderedMedia">
): string | null {
  const media = segment.renderedMedia;
  if (!media || media.type === "map") return null;
  const candidate = media as {
    publishedAt?: unknown;
    capturedAt?: unknown;
    retrievedAt?: unknown;
  };
  for (const key of ["publishedAt", "capturedAt", "retrievedAt"] as const) {
    const value = candidate[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return null;
}

/**
 * Moteur TTS déduit de l'identifiant de voix, sans rien deviner :
 * - égal à la voix Kokoro par défaut configurée -> "kokoro" ;
 * - voix Edge Neural (`fr-FR-…Neural`) -> "msedge-tts" ;
 * - tout autre identifiant (dont Piper, non reconnaissable à l'identifiant)
 *   -> `null` (moteur non déterminé), jamais une valeur inventée.
 */
export function resolveTtsEngineForVoice(
  voice: string | null | undefined,
  kokoroDefaultVoice?: string | null
): ProvenanceTtsEngine | null {
  const clean = (voice || "").trim();
  if (!clean) return null;
  if (kokoroDefaultVoice && clean === kokoroDefaultVoice.trim()) return "kokoro";
  if (/^[a-z]{2}-[A-Z]{2}-.+Neural$/.test(clean)) return "msedge-tts";
  return null;
}

/**
 * Convertit une affirmation vérifiée en entrée ClaimReview (schema.org,
 * JSON-LD). Retourne `null` quand le texte de l'affirmation est vide :
 * aucune entrée vide n'est émise.
 */
export function toProvenanceClaimReview(
  input: ProvenanceClaimReviewInput
): ProvenanceClaimReview | null {
  const claimReviewed = (input.claim || "").trim();
  if (!claimReviewed) return null;
  const claimant = (input.claimant || "").trim() || null;
  const reviewer = (input.reviewer || "").trim() || null;
  const datePublished = (input.date || "").trim() || null;
  const sourceUrl = (input.sourceUrl || "").trim() || null;
  const rating = input.rating ?? null;
  const reviewRating =
    rating !== null &&
    rating !== "unverified" &&
    PROVENANCE_CLAIM_RATING_VALUES[rating] !== undefined
      ? {
          "@type": "Rating" as const,
          ratingValue: PROVENANCE_CLAIM_RATING_VALUES[rating],
          bestRating: 5,
          worstRating: 1,
          alternateName:
            (input.ratingLabel || "").trim() ||
            PROVENANCE_CLAIM_RATING_LABELS[rating],
        }
      : null;
  return {
    "@context": "https://schema.org",
    "@type": "ClaimReview",
    claimReviewed,
    author: reviewer ? { "@type": "Organization", name: reviewer } : null,
    reviewRating,
    datePublished,
    url: sourceUrl,
    itemReviewed: {
      "@type": "Claim",
      author: claimant ? { "@type": "Organization", name: claimant } : null,
      datePublished,
      appearance: sourceUrl,
    },
  };
}

/** Terme de type de source numérique avec son URI canonique IPTC. */
export function toProvenanceDigitalSourceTypeTerm(
  code: ProvenanceDigitalSourceType
): ProvenanceDigitalSourceTypeTerm {
  return { code, uri: `${IPTC_DIGITAL_SOURCE_TYPE_BASE_URI}${code}` };
}

/**
 * Normalise un sujet média IPTC : code à 8 chiffres -> URI canonique et
 * QCode `medtop:<code>` ; URI complète acceptée telle quelle (code
 * déduit quand elle se termine par 8 chiffres). Retourne `null` pour une
 * entrée sans code ni URI valides : aucun sujet inventé.
 */
export function normalizeProvenanceMediaTopic(
  input: ProvenanceIptcMediaTopicInput
): ProvenanceIptcMediaTopic | null {
  const name = (input.name || "").trim() || null;
  const uri = (input.uri || "").trim();
  if (uri.startsWith(IPTC_MEDIA_TOPIC_BASE_URI)) {
    const code = uri.slice(IPTC_MEDIA_TOPIC_BASE_URI.length);
    return {
      code: /^\d{8}$/.test(code) ? `medtop:${code}` : null,
      name,
      uri,
    };
  }
  const code = (input.code || "").trim();
  if (/^\d{8}$/.test(code)) {
    return {
      code: `medtop:${code}`,
      name,
      uri: `${IPTC_MEDIA_TOPIC_BASE_URI}${code}`,
    };
  }
  return null;
}

/**
 * Type de source numérique IPTC d'un segment, déduit de son type réel :
 * - `AI_RECONSTRUCTION` -> `trainedAlgorithmicMedia` (créé par IA générative) ;
 * - `MAP` / `CHART` (rendus par le code du studio, sans modèle entraîné)
 *   -> `algorithmicMedia` (média purement algorithmique) ;
 * - `ARCHIVAL` -> `null` : la méthode de capture d'une archive est
 *   inconnue, on ne la devine pas (`digitalCapture` ne serait qu'une
 *   supposition).
 */
export function resolveSegmentDigitalSourceType(
  type: ProvenanceAssetType
): ProvenanceDigitalSourceType | null {
  if (type === "AI_RECONSTRUCTION") return "trainedAlgorithmicMedia";
  if (type === "MAP" || type === "CHART") return "algorithmicMedia";
  return null;
}

/**
 * Type de source numérique de l'édition : le code unique quand TOUS les
 * segments le partagent (aucun segment inconnu), `null` sinon — un
 * mélange (ex. reconstruction IA + archive à la source inconnue) ne doit
 * pas être résumé par un seul code, le détail figure sur chaque segment.
 */
export function resolveEditionDigitalSourceType(
  types: ReadonlyArray<ProvenanceDigitalSourceType | null>
): ProvenanceDigitalSourceType | null {
  if (types.length === 0) return null;
  const first = types[0];
  if (first === null || first === undefined) return null;
  return types.every((t) => t === first) ? first : null;
}

function toProvenanceSegment(segment: SegmentMediaRightsEvaluation): ProvenanceSegment {
  const type = resolveSegmentProvenanceType(segment);
  return {
    digitalSourceType: resolveSegmentDigitalSourceType(type),
    segmentId: segment.segmentId,
    storyId: segment.storyId,
    segmentIndex: segment.segmentIndex,
    globalSegmentIndex: segment.globalSegmentIndex,
    segmentTitle: segment.segmentTitle,
    source: segment.source,
    date: resolveSegmentProvenanceDate(segment),
    type,
    isAiReconstruction: segment.isAiReconstruction === true,
    mediaType: segment.mediaType,
    assetId: segment.assetId,
    license: segment.license || null,
  };
}

/**
 * Construit le manifeste de provenance. Le texte de la mention article 50
 * est repris tel quel depuis l'objet `aiActDisclosure` fourni par
 * l'appelant (calculé par `computeAiActDisclosure`) : il n'est jamais
 * reformulé ici. `c2paSigned` vaut toujours `false`.
 */
export function buildProvenanceManifest(input: ProvenanceManifestInput): ProvenanceManifest {
  const exportedAt = input.exportedAt || new Date().toISOString();
  const approvals = [...input.review.approvals];
  const firstApproval = approvals[0];
  const segments = input.segments.map(toProvenanceSegment);
  const claimReviews: ProvenanceClaimReview[] = [];
  for (const claim of input.claims ?? []) {
    const entry = toProvenanceClaimReview(claim);
    if (entry) claimReviews.push(entry);
  }
  const mediaTopics: ProvenanceIptcMediaTopic[] = [];
  for (const topic of input.iptc?.mediaTopics ?? []) {
    const entry = normalizeProvenanceMediaTopic(topic);
    if (entry) mediaTopics.push(entry);
  }
  const editionDigitalSourceType =
    input.iptc?.digitalSourceType ??
    resolveEditionDigitalSourceType(
      segments.map((s) => s.digitalSourceType)
    );
  return {
    schemaVersion: PROVENANCE_SCHEMA_VERSION,
    format: PROVENANCE_FORMAT,
    generator: "AI News Studio",
    editionId: input.editionId,
    title: (input.title || "").trim() || null,
    exportedAt,
    c2paSigned: false,
    signature: {
      signed: false,
      method: null,
      note: "Sidecar de provenance local non signé : aucune signature cryptographique C2PA n'est appliquée à ce fichier.",
    },
    review: {
      status: input.review.status,
      canExport: input.review.canExport,
      approved: input.review.canExport,
      approvedCount: input.review.approvedCount,
      totalCount: input.review.totalCount,
      approvedBy: firstApproval?.approvedBy ?? null,
      approvedAt: firstApproval?.approvedAt ?? null,
      approvals,
    },
    tts: {
      engine: input.tts.engine,
      voice: (input.tts.voice || "").trim() || null,
    },
    aiActDisclosure: input.aiActDisclosure,
    claimReviews,
    iptc: {
      mediaTopics,
      digitalSourceType:
        editionDigitalSourceType === null
          ? null
          : toProvenanceDigitalSourceTypeTerm(editionDigitalSourceType),
    },
    segments,
    counts: {
      totalSegments: segments.length,
      aiReconstructionCount: segments.filter((s) => s.type === "AI_RECONSTRUCTION").length,
      mapCount: segments.filter((s) => s.type === "MAP").length,
      chartCount: segments.filter((s) => s.type === "CHART").length,
      archivalCount: segments.filter((s) => s.type === "ARCHIVAL").length,
    },
  };
}

/**
 * Nom de fichier du sidecar, dans le style des autres exports
 * (`buildCoverFilename`) : titre passé en slug, suffixe `_BROUILLON`
 * quand la relecture P0-A n'est pas terminée, horodatage ISO lisible.
 */
export function buildProvenanceFilename(
  baseTitle: string | undefined | null,
  options?: { exportedAt?: string; isApproved?: boolean }
): string {
  const raw = (baseTitle || "").trim();
  const slug =
    raw
      .replace(/\s+/g, "-")
      .replace(/[^\p{L}\p{N}_-]+/gu, "")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "") || "edition";
  const timestamp = (options?.exportedAt || new Date().toISOString()).replace(/[:.]/g, "-");
  const suffix = options?.isApproved === false ? "_BROUILLON" : "";
  return `${slug}-provenance-${timestamp}${suffix}.json`;
}
