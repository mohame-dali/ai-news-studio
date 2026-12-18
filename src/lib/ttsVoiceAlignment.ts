/**
 * Deterministic Arabic/Latin script detection and TTS voice alignment helpers.
 * Pure & browser-safe (no node:* imports, no randomness).
 */

export type DetectedTextScript = 'arabic' | 'latin' | 'other';

export const DEFAULT_FRENCH_EDGE_VOICE = 'fr-FR-RemyMultilingualNeural';
export const DEFAULT_ARABIC_EDGE_VOICE = 'ar-SA-HamedNeural';

const ARABIC_LETTER_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g;
const LATIN_LETTER_RE = /[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF]/g;

/**
 * Counts Arabic vs Latin letters deterministically to identify the dominant script
 * of a narration string.
 */
export function detectDominantScript(text: string): DetectedTextScript {
  if (!text) return 'other';
  const arabicMatches = text.match(ARABIC_LETTER_RE);
  const latinMatches = text.match(LATIN_LETTER_RE);
  const arabicCount = arabicMatches ? arabicMatches.length : 0;
  const latinCount = latinMatches ? latinMatches.length : 0;

  if (arabicCount > 0 && latinCount === 0) {
    return 'arabic';
  }
  if (arabicCount >= 3 && arabicCount >= latinCount) {
    return 'arabic';
  }
  if (latinCount > 0) {
    return 'latin';
  }
  return 'other';
}

export function isArabicVoiceId(voiceId?: string | null): boolean {
  const clean = (voiceId || '').trim().toLowerCase();
  return clean.startsWith('ar-');
}

export function isFrenchVoiceId(voiceId?: string | null): boolean {
  const clean = (voiceId || '').trim().toLowerCase();
  return (
    clean.startsWith('fr-') ||
    clean === 'ff_siwis' ||
    clean === 'kokoro' ||
    clean.startsWith('kokoro:')
  );
}

export interface VoiceScriptAlignmentParams {
  text: string;
  selectedVoice?: string | null;
  actualVoice?: string | null;
  providerUsed?: 'msedge-tts' | 'kokoro';
  fallbackUsed?: boolean;
  projectLanguage?: string | null;
}

export interface VoiceScriptAlignmentResult {
  scriptDetected: DetectedTextScript;
  voiceMismatch: boolean;
  voiceWarning?: string;
}

/**
 * Evaluates whether the voice actually used to synthesize `text` matches its script.
 * Explicitly flags Arabic narration paired with a French-only voice (including Kokoro `ff_siwis` fallback).
 */
export function evaluateTtsVoiceScriptAlignment(
  params: VoiceScriptAlignmentParams
): VoiceScriptAlignmentResult {
  const detectedFromText = detectDominantScript(params.text || '');
  const langLower = (params.projectLanguage || '').trim().toLowerCase();
  const scriptDetected: DetectedTextScript =
    detectedFromText === 'other' && langLower.startsWith('ar')
      ? 'arabic'
      : detectedFromText;

  const effectiveVoice = (params.actualVoice || params.selectedVoice || '').trim();
  const isArabicText = scriptDetected === 'arabic';
  const voiceIsArabic = isArabicVoiceId(effectiveVoice);
  const voiceIsFrench = isFrenchVoiceId(effectiveVoice);

  if (isArabicText && !voiceIsArabic) {
    const isKokoroFallback =
      params.providerUsed === 'kokoro' && Boolean(params.fallbackUsed);
    const voiceLabel = effectiveVoice || 'fr-FR';
    const voiceWarning = isKokoroFallback
      ? `Texte en arabe détecté : repli local Kokoro-82M (${voiceLabel}) limité au français. La prononciation arabe peut être incorrecte tant qu'Edge TTS est hors ligne.`
      : voiceIsFrench
        ? `Texte en arabe détecté mais la voix sélectionnée (${voiceLabel}) est francophone. Choisissez une voix arabe (ar-*) pour une prononciation fidèle.`
        : `Texte en arabe détecté mais la voix sélectionnée (${voiceLabel}) ne correspond pas au script arabe. Choisissez une voix arabe (ar-*).`;
    return {
      scriptDetected,
      voiceMismatch: true,
      voiceWarning,
    };
  }

  return {
    scriptDetected,
    voiceMismatch: false,
  };
}
