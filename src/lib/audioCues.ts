/**
 * AI News Studio — Mixage audio déterministe (module feuille, sans import).
 *
 * Source unique de vérité pour les paramètres de mixage broadcast :
 * - Lit de fond à -19 dB sous la voix, ducking sidechain 6–12 dB,
 *   creux de clarté vocale 2–4 kHz, loudnorm final -14 LUFS / -1 dBTP.
 * - Carte événement -> SFX déterministe (aucun aléa : `Math.random()` est
 *   interdit ici comme dans les moteurs de rendu).
 *
 * Ce module est volontairement une feuille sans dépendance : il est importé
 * à la fois par `src/config/motionConfig.ts` (côté éditeur) et par
 * `server/handlers/transcodeHandler.ts` (côté FFmpeg). Importer `motionConfig`
 * depuis le serveur créerait un cycle (`motionConfig` importe les tokens Vox
 * via l'alias `@/`, non résolu par `node server.ts`) : ne jamais le faire.
 * Voir `src/scenes/vox/voxTiming.ts` pour le même motif (P2).
 */

/** Niveau du lit musical sous la voix, en dB (cible -18 à -20 dB). */
export const AUDIO_BED_LEVEL_DB = -19;
/** Profondeur de ducking sidechain, en dB (cible 6–12 dB). */
export const AUDIO_SIDECHAIN_DUCK_DB = 9;
/** Plancher de bruit de salle (room tone), en dB. */
export const AUDIO_ROOM_TONE_DB = -55;
/** Graine fixe du bruit de salle : le bruit est reproductible. */
export const AUDIO_ROOM_TONE_SEED = 7;

export interface AudioDuckingConfig {
  /** Lit de fond sous la voix, en dB (négatif). */
  bedLevelDb: number;
  /** Profondeur de ducking sidechain, en dB. */
  sidechainDuckDb: number;
  /** Seuil du compresseur sidechain (0–1). */
  sidechainThreshold: number;
  /** Ratio du compresseur sidechain. */
  sidechainRatio: number;
  /** Attaque du sidechain, en ms. */
  sidechainAttackMs: number;
  /** Relâchement du sidechain, en ms. */
  sidechainReleaseMs: number;
  /** Centre du creux de clarté vocale, en Hz (bande 2–4 kHz). */
  vocalCarveCenterHz: number;
  /** Profondeur du creux de clarté vocale, en dB (négatif). */
  vocalCarveGainDb: number;
  /** Plancher de bruit de salle, en dB. */
  roomToneDb: number;
  /** Graine fixe du bruit de salle. */
  roomToneSeed: number;
  /** Niveau intégré cible du loudnorm final, en LUFS. */
  loudnormIntegratedLufs: number;
  /** Crête vraie maximale du loudnorm final, en dBTP. */
  loudnormTruePeakDb: number;
  /** Plage de loudness (LRA) du loudnorm final. */
  loudnormLra: number;
}

/**
 * Paramètres de ducking / mixage. `duckLevel` / `restoreLevel` /
 * `rampDownSeconds` / `rampUpSeconds` sont les champs historiques de
 * `motionConfig.ducking` (conservés pour compatibilité) ; les champs
 * ci-dessus sont la source de vérité consommée par le transcodage.
 */
export const AUDIO_DUCKING: AudioDuckingConfig & {
  duckLevel: number;
  restoreLevel: number;
  rampDownSeconds: number;
  rampUpSeconds: number;
} = {
  bedLevelDb: AUDIO_BED_LEVEL_DB,
  sidechainDuckDb: AUDIO_SIDECHAIN_DUCK_DB,
  sidechainThreshold: 0.02,
  sidechainRatio: 6,
  sidechainAttackMs: 25,
  sidechainReleaseMs: 350,
  vocalCarveCenterHz: 3000,
  vocalCarveGainDb: -6,
  roomToneDb: AUDIO_ROOM_TONE_DB,
  roomToneSeed: AUDIO_ROOM_TONE_SEED,
  loudnormIntegratedLufs: -14,
  loudnormTruePeakDb: -1,
  loudnormLra: 11,
  duckLevel: 0.15,
  restoreLevel: 0.5,
  rampDownSeconds: 0.2,
  rampUpSeconds: 0.4,
};

/** Filtre loudnorm final, construit depuis `AUDIO_DUCKING`. */
export function buildLoudnormFilter(): string {
  return `loudnorm=I=${AUDIO_DUCKING.loudnormIntegratedLufs}:TP=${AUDIO_DUCKING.loudnormTruePeakDb}:LRA=${AUDIO_DUCKING.loudnormLra}`;
}

/** Convertit des dB en gain linéaire (20 * log10). */
export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

export type AudioSfxCueType =
  | "highlightSweep"
  | "mapZoom"
  | "statReveal"
  | "cardPop"
  | "documentOpen";

export interface AudioSfxCueSpec {
  /** Durée totale du SFX, en ms. */
  durationMs: number;
  /** Décalage avant la coupe, en ms (0 = le SFX démarre sur l'événement). */
  preCutMs: number;
  /** Gain linéaire du SFX. */
  gain: number;
  /** Description française, pour l'éditeur. */
  label: string;
}

/**
 * Carte événement -> SFX. Déterministe : mêmes événements, mêmes filtres.
 * Les horodatages (`atSec`) proviennent exclusivement des frontières de
 * plans / événements du render spec (`src/scenes/renderSpec.ts`) : le graphe
 * FFmpeg les borne mais ne les invente jamais.
 */
export const AUDIO_SFX_CUES: Record<AudioSfxCueType, AudioSfxCueSpec> = {
  /** Balayage de surligneur : ~180 ms, sweep aigu discret. */
  highlightSweep: { durationMs: 180, preCutMs: 0, gain: 0.06, label: "Balayage de surligneur" },
  /** Zoom de carte : ~450 ms, whoosh démarrant 15 ms avant la coupe. */
  mapZoom: { durationMs: 450, preCutMs: 15, gain: 0.08, label: "Zoom de carte" },
  /** Révélation de chiffre : tick ~120 ms puis impact doux ~250 ms. */
  statReveal: { durationMs: 370, preCutMs: 0, gain: 0.08, label: "Révélation de chiffre" },
  /** Apparition de carte : pop court ~90 ms. */
  cardPop: { durationMs: 90, preCutMs: 0, gain: 0.07, label: "Apparition de carte" },
  /** Ouverture de document : froissement filtré ~300 ms. */
  documentOpen: { durationMs: 300, preCutMs: 0, gain: 0.05, label: "Ouverture de document" },
};

export interface AudioCueEvent {
  type: AudioSfxCueType;
  /** Horodatage de l'événement, en secondes (frontière de plan / événement). */
  atSec: number;
}

export const MAX_AUDIO_CUE_EVENTS = 32;

/** Types de SFX connus (garde-fou de validation). */
export function isAudioSfxCueType(value: unknown): value is AudioSfxCueType {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(AUDIO_SFX_CUES, value)
  );
}

/**
 * Valide et borne une liste d'événements SFX (mêmes bornes que les repères
 * de transition historiques) : horodatages finis, > 0,05 s, ≤ 600 s,
 * avant la fin de la piste, 32 événements maximum, ordre conservé.
 */
export function sanitizeAudioCueEvents(
  events: unknown,
  expectedDurationSec: number
): AudioCueEvent[] {
  if (!Array.isArray(events)) return [];
  const safeDuration =
    typeof expectedDurationSec === "number" && Number.isFinite(expectedDurationSec)
      ? Math.max(0.1, expectedDurationSec)
      : 0.1;
  const out: AudioCueEvent[] = [];
  for (const item of events) {
    if (out.length >= MAX_AUDIO_CUE_EVENTS) break;
    if (typeof item !== "object" || item === null) continue;
    const { type, atSec } = item as { type?: unknown; atSec?: unknown };
    if (!isAudioSfxCueType(type)) continue;
    const ts = Number(atSec);
    if (!Number.isFinite(ts) || ts <= 0.05 || ts > 600) continue;
    if (ts >= safeDuration - 0.15) continue;
    out.push({ type, atSec: ts });
  }
  return out;
}

/**
 * Construit les étages FFmpeg d'un événement SFX (sources `aevalsrc` /
 * `anoisesrc`, toutes déterministes). Retourne les étages et le libellé de
 * sortie à mixer. Le bruit de `documentOpen` utilise une graine fixe.
 */
export function buildSfxCueFilter(
  event: AudioCueEvent,
  index: number
): { stages: string[]; label: string } {
  const spec = AUDIO_SFX_CUES[event.type];
  const baseDelayMs = Math.max(1, Math.round(event.atSec * 1000) - spec.preCutMs);
  const d = (spec.durationMs / 1000).toFixed(3);
  const label = `sfx_${index}`;
  switch (event.type) {
    case "highlightSweep": {
      // Sweep aigu 900 -> 1800 Hz, 180 ms, attaque douce.
      return {
        stages: [
          `aevalsrc=${spec.gain}*(sin(2*PI*(900+900*(t/${d}))*t))*sin(PI*t/${d}):s=44100:c=stereo:d=${d},adelay=${baseDelayMs}|${baseDelayMs}[${label}]`,
        ],
        label: `[${label}]`,
      };
    }
    case "mapZoom": {
      // Whoosh 110 -> 320 Hz sur 450 ms, démarrant 15 ms avant la coupe.
      return {
        stages: [
          `aevalsrc=${spec.gain}*(sin(2*PI*(110+210*(t/${d}))*t)+0.35*sin(2*PI*(220+420*(t/${d}))*t))*sin(PI*t/${d}):s=44100:c=stereo:d=${d},adelay=${baseDelayMs}|${baseDelayMs}[${label}]`,
        ],
        label: `[${label}]`,
      };
    }
    case "statReveal": {
      // Tick 2000 Hz (~120 ms) puis impact doux 160 Hz (~250 ms).
      const tickDelayMs = baseDelayMs;
      const impactDelayMs = baseDelayMs + 120;
      return {
        stages: [
          `aevalsrc=${spec.gain}*sin(2*PI*2000*t)*exp(-30*t):s=44100:c=stereo:d=0.120,adelay=${tickDelayMs}|${tickDelayMs}[${label}_tick]`,
          `aevalsrc=${spec.gain}*sin(2*PI*160*t)*exp(-14*t):s=44100:c=stereo:d=0.250,adelay=${impactDelayMs}|${impactDelayMs}[${label}_impact]`,
          `[${label}_tick][${label}_impact]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[${label}]`,
        ],
        label: `[${label}]`,
      };
    }
    case "cardPop": {
      // Pop court : 600 Hz, décroissance rapide, 90 ms.
      return {
        stages: [
          `aevalsrc=${spec.gain}*sin(2*PI*600*t)*exp(-40*t):s=44100:c=stereo:d=${d},adelay=${baseDelayMs}|${baseDelayMs}[${label}]`,
        ],
        label: `[${label}]`,
      };
    }
    case "documentOpen": {
      // Froissement : bruit rose filtré passe-bande, graine fixe, 300 ms.
      return {
        stages: [
          `anoisesrc=color=pink:d=${d}:seed=${AUDIO_DUCKING.roomToneSeed},bandpass=f=1800:width_type=h:width=1200,volume=${spec.gain},adelay=${baseDelayMs}|${baseDelayMs}[${label}]`,
        ],
        label: `[${label}]`,
      };
    }
  }
}

/**
 * Plancher de bruit de salle : bruit rose à -55 dB, durée exacte de la
 * piste, graine fixe. Évite le silence numérique mort sous la narration.
 */
export function buildRoomToneFilter(durationSec: number): {
  stage: string;
  label: string;
} {
  const safeDuration = Math.max(0.1, Number(durationSec) || 0.1).toFixed(3);
  const gain = dbToGain(AUDIO_DUCKING.roomToneDb).toFixed(5);
  return {
    stage: `anoisesrc=color=pink:d=${safeDuration}:seed=${AUDIO_DUCKING.roomToneSeed},volume=${gain}[room_tone]`,
    label: "[room_tone]",
  };
}

/**
 * Lit instrumental de synthèse (optionnel, désactivé par défaut) : nappe
 * douce, deux sinus (110 Hz + 164,81 Hz) avec trémolo lent, passe-bas
 * 400 Hz, au niveau du lit de fond (-19 dB). Aucun fichier externe.
 */
export function buildSynthBedFilter(durationSec: number): {
  stage: string;
  label: string;
} {
  const safeDuration = Math.max(0.1, Number(durationSec) || 0.1).toFixed(3);
  const gain = dbToGain(AUDIO_DUCKING.bedLevelDb).toFixed(4);
  return {
    stage:
      `aevalsrc=0.5*sin(2*PI*110*t)+0.35*sin(2*PI*164.81*t):s=44100:c=stereo:d=${safeDuration},` +
      `tremolo=f=0.1:d=0.3,lowpass=f=400,volume=${gain}[synth_bed]`,
    label: "[synth_bed]",
  };
}
