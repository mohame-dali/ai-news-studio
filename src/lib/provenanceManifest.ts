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
 * Aucune dépendance d'exécution, aucun `Math.random` (P0-C) : la
 * construction est déterministe.
 */
import type { AiActDisclosure } from "./aiActDisclosure";
import type { SegmentMediaRightsEvaluation } from "./renderedMedia";
import type { EditorialStatus } from "@/types";

export const PROVENANCE_SCHEMA_VERSION = 1;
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

function toProvenanceSegment(segment: SegmentMediaRightsEvaluation): ProvenanceSegment {
  return {
    segmentId: segment.segmentId,
    storyId: segment.storyId,
    segmentIndex: segment.segmentIndex,
    globalSegmentIndex: segment.globalSegmentIndex,
    segmentTitle: segment.segmentTitle,
    source: segment.source,
    date: resolveSegmentProvenanceDate(segment),
    type: resolveSegmentProvenanceType(segment),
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
