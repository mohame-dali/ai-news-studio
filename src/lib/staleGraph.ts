/**
 * staleGraph.ts — Graphe de dépendances « entrées → segment rendu ».
 *
 * But : savoir, pour chaque segment d'une édition, quelles entrées
 * (texte du script, sources, média, voix, preset) ont produit son dernier
 * rendu, et signaler le segment comme PÉRIMÉ dès qu'une entrée change.
 * Le cockpit consomme le type `StaleInfo` pour ses badges.
 *
 * Portée :
 * - Feuille navigateur : zéro import du code applicatif, sauf
 *   `contentFingerprint` (`./contentHash.ts`, feuille sans import).
 *   Les empreintes sont des jetons de détection de changement (FNV-1a
 *   64 bits sur JSON canonique), pas des empreintes de sécurité : les
 *   clés SHA-256 vivent dans `server/lib/segmentCache.ts` et dans
 *   `src/lib/scriptFingerprint.ts` (approbation par story, grain plus gros).
 * - La granularité est le segment (plus fine que l'approbation par story
 *   de `scriptFingerprint.ts`) ; les deux systèmes coexistent : l'un
 *   verrouille la validation éditoriale, l'autre l'actualité du rendu.
 * - Pur et déterministe : aucune entrée/sortie, aucun Math.random.
 *   L'horloge est injectable (`nowMs`) pour les tests.
 *
 * Contrat `StaleInfo` (consommé par le cockpit) :
 * - `stale: false` + `renderedAt: null` = segment jamais enregistré
 *   (jamais rendu dans cette session) — pas périmé, mais sans rendu.
 * - `stale: true` = rendu enregistré, puis au moins une entrée a changé ;
 *   `staleInputs` nomme les entrées concernées, dans l'ordre fixe
 *   script, sources, media, voice, preset ; `inputsChangedAt` est
 *   l'horodatage de la première détection de la divergence en cours.
 * - Si l'utilisateur annule sa modification (retour aux entrées
 *   enregistrées), le segment redevient frais (`stale: false`,
 *   `inputsChangedAt: null`).
 *
 * Exécution des tests : `npx tsx --test src/lib/staleGraph.test.ts`
 */

import { contentFingerprint } from "./contentHash";

/** Noms d'entrées suivies, dans l'ordre fixe de `staleInputs`. */
export type StaleInputName = "script" | "sources" | "media" | "voice" | "preset";

export const STALE_INPUT_NAMES: readonly StaleInputName[] = [
  "script",
  "sources",
  "media",
  "voice",
  "preset",
];

/**
 * Entrées observables d'un segment au moment de son rendu.
 * `sources` et `media` acceptent n'importe quelle valeur JSON : c'est
 * l'empreinte canonique qui les compare, pas l'identité d'objet.
 */
export interface SegmentInputs {
  /** Identifiant stable du segment (ex. `storyId:segmentId`). */
  segmentId: string;
  /** Texte parlé du segment (texte brut, sans mise en forme). */
  script: string;
  /** Sources éditoriales du segment (noms / URL). */
  sources?: unknown;
  /** Média actif du segment (identité, licence, découpe, filtres). */
  media?: unknown;
  /** Voix TTS effective du segment. */
  voice?: string;
  /** Preset / format éditorial effectif du segment. */
  preset?: string;
}

/** Empreintes des entrées d'un segment, une par nom d'entrée. */
export type SegmentInputFingerprints = Record<StaleInputName, string>;

export interface RecordedSegmentInputs {
  segmentId: string;
  fingerprints: SegmentInputFingerprints;
  /** Horodatage (ms, époque) du rendu enregistré. */
  renderedAt: number;
  /** Horodatage de la première détection de la divergence en cours, sinon null. */
  inputsChangedAt: number | null;
}

/**
 * État de fraîcheur d'un segment, tel que consommé par les badges du cockpit.
 * `renderedAt` et `inputsChangedAt` sont null quand le segment n'a jamais
 * été enregistré (aucun rendu connu dans cette session).
 */
export interface StaleInfo {
  segmentId: string;
  stale: boolean;
  staleInputs: StaleInputName[];
  renderedAt: number | null;
  inputsChangedAt: number | null;
}

/** Empreintes canoniques des entrées d'un segment (fonction pure). */
export function fingerprintSegmentInputs(
  inputs: SegmentInputs
): SegmentInputFingerprints {
  return {
    script: contentFingerprint(String(inputs.script ?? "").trim()),
    sources: contentFingerprint(inputs.sources ?? null),
    media: contentFingerprint(inputs.media ?? null),
    voice: contentFingerprint(String(inputs.voice ?? "").trim()),
    preset: contentFingerprint(String(inputs.preset ?? "").trim()),
  };
}

/** Noms des entrées dont les empreintes diffèrent, dans l'ordre fixe. */
export function diffInputFingerprints(
  previous: SegmentInputFingerprints,
  current: SegmentInputFingerprints
): StaleInputName[] {
  const changed: StaleInputName[] = [];
  for (const name of STALE_INPUT_NAMES) {
    if (previous[name] !== current[name]) {
      changed.push(name);
    }
  }
  return changed;
}

export class StaleGraph {
  private readonly records = new Map<string, RecordedSegmentInputs>();

  get size(): number {
    return this.records.size;
  }

  /** Enregistre les entrées qui ont produit le rendu d'un segment (à appeler après un rendu réussi). */
  record(inputs: SegmentInputs, nowMs: number = Date.now()): RecordedSegmentInputs {
    const recorded: RecordedSegmentInputs = {
      segmentId: inputs.segmentId,
      fingerprints: fingerprintSegmentInputs(inputs),
      renderedAt: nowMs,
      inputsChangedAt: null,
    };
    this.records.set(inputs.segmentId, recorded);
    return { ...recorded, fingerprints: { ...recorded.fingerprints } };
  }

  /** Lecture brute de l'enregistrement d'un segment, si présent. */
  getRecorded(segmentId: string): RecordedSegmentInputs | undefined {
    const recorded = this.records.get(segmentId);
    if (!recorded) return undefined;
    return { ...recorded, fingerprints: { ...recorded.fingerprints } };
  }

  getRecordedSegmentIds(): string[] {
    return Array.from(this.records.keys());
  }

  /**
   * Compare les entrées courantes d'un segment à son rendu enregistré.
   * Ne modifie rien si le segment n'a jamais été enregistré.
   */
  check(
    segmentId: string,
    currentInputs: SegmentInputs,
    nowMs: number = Date.now()
  ): StaleInfo {
    const recorded = this.records.get(segmentId);
    if (!recorded) {
      return {
        segmentId,
        stale: false,
        staleInputs: [],
        renderedAt: null,
        inputsChangedAt: null,
      };
    }
    const current = fingerprintSegmentInputs(currentInputs);
    const changed = diffInputFingerprints(recorded.fingerprints, current);
    if (changed.length === 0) {
      if (recorded.inputsChangedAt !== null) {
        recorded.inputsChangedAt = null;
      }
      return {
        segmentId,
        stale: false,
        staleInputs: [],
        renderedAt: recorded.renderedAt,
        inputsChangedAt: null,
      };
    }
    if (recorded.inputsChangedAt === null) {
      recorded.inputsChangedAt = nowMs;
    }
    return {
      segmentId,
      stale: true,
      staleInputs: changed,
      renderedAt: recorded.renderedAt,
      inputsChangedAt: recorded.inputsChangedAt,
    };
  }

  /** Vérifie plusieurs segments en une passe (même horloge pour tous). */
  checkMany(inputs: SegmentInputs[], nowMs: number = Date.now()): StaleInfo[] {
    return inputs.map((entry) => this.check(entry.segmentId, entry, nowMs));
  }

  clear(): void {
    this.records.clear();
  }
}

const defaultGraph = new StaleGraph();

/** Instance partagée par défaut (durée de vie de la page / session). */
export function getDefaultStaleGraph(): StaleGraph {
  return defaultGraph;
}

export function recordSegmentInputs(
  inputs: SegmentInputs,
  nowMs: number = Date.now()
): RecordedSegmentInputs {
  return defaultGraph.record(inputs, nowMs);
}

export function checkSegmentStale(
  segmentId: string,
  currentInputs: SegmentInputs,
  nowMs: number = Date.now()
): StaleInfo {
  return defaultGraph.check(segmentId, currentInputs, nowMs);
}

export function checkSegmentsStale(
  inputs: SegmentInputs[],
  nowMs: number = Date.now()
): StaleInfo[] {
  return defaultGraph.checkMany(inputs, nowMs);
}

export function getRecordedSegmentIds(): string[] {
  return defaultGraph.getRecordedSegmentIds();
}

export function resetStaleGraphForTesting(): void {
  defaultGraph.clear();
}
