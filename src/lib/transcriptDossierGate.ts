import type {
  ClaimEditorialResolution,
  DossierClaimEntry,
  TranscriptDossier,
} from "../types/index.ts";
import {
  type ScriptGenerationReadiness,
  computeCombinedResearchFingerprint,
  computeExternalSourcesFingerprint,
  computeTranscriptDossierFingerprint,
  evaluateScriptGenerationReadiness,
} from "./editorialGate.ts";

export type { ScriptGenerationReadiness };

export {
  computeCombinedResearchFingerprint,
  computeExternalSourcesFingerprint,
  computeTranscriptDossierFingerprint,
  evaluateScriptGenerationReadiness,
};

/**
 * Extract candidate factual/attribution/quote sentences from a transcript string
 * so the journalist can verify, reject, or attribute each claim explicitly.
 */
export function buildDossierFromTranscript(params: {
  videoId: string;
  title?: string;
  channelTitle: string;
  watchUrl: string;
  publishedAt?: string;
  language?: string;
  sourceKind?: "srt" | "whisper" | "manual";
  fullText: string;
  existingDossier?: TranscriptDossier | null;
}): TranscriptDossier {
  const now = new Date().toISOString();
  const cleanText = (params.fullText || "").replace(/\s+/g, " ").trim();
  const sentences = cleanText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 16);

  const existingByKey = new Map<string, DossierClaimEntry>();
  for (const prev of params.existingDossier?.claims || []) {
    existingByKey.set(prev.claimText.trim().toLowerCase(), prev);
  }

  const claims: DossierClaimEntry[] = [];
  const directQuotes: TranscriptDossier["directQuotes"] = [];
  const opinions: TranscriptDossier["opinions"] = [];
  const claimsRequiringVerification: string[] = [];

  const candidateSentences = sentences.slice(0, 8);
  candidateSentences.forEach((sentence, idx) => {
    const key = sentence.toLowerCase();
    const prev = existingByKey.get(key);
    const quoteMatch = sentence.match(/[«"“]([^»"”]{8,})[»"”]/);
    if (quoteMatch && directQuotes.length < 4) {
      directQuotes.push({
        id: `quote-${idx + 1}`,
        quote: quoteMatch[1].trim(),
        speaker: params.channelTitle,
        sourceTitle: params.title,
      });
    }

    const looksLikeOpinion =
      /\b(?:je pense|selon moi|a mon avis|il faut|nous devons|estime|juge)\b/i.test(
        sentence
      );
    if (looksLikeOpinion && opinions.length < 4) {
      opinions.push({ text: sentence, speaker: params.channelTitle });
    }

    const resolution: ClaimEditorialResolution = prev?.resolution ?? {
      status: "unresolved",
      materialToCentralClaim: /\d/.test(sentence) || idx < 2,
      contradictsVerifiedSource: false,
    };

    claims.push({
      id: prev?.id || `claim-${idx + 1}`,
      claimText: sentence,
      speaker: params.channelTitle,
      resolution,
    });
    if (resolution.status === "unresolved") {
      claimsRequiringVerification.push(sentence);
    }
  });

  return {
    videoId: params.videoId,
    title: params.title,
    channelTitle: params.channelTitle,
    watchUrl: params.watchUrl,
    publishedAt: params.publishedAt,
    language: params.language || "fr",
    sourceKind: params.sourceKind || "srt",
    fullText: cleanText,
    reviewed: false,
    claims,
    claimsRequiringVerification,
    directQuotes,
    opinions,
    createdAt: params.existingDossier?.createdAt || now,
    updatedAt: now,
  };
}

export function resolveDossierClaim(
  dossier: TranscriptDossier,
  claimId: string,
  resolution: ClaimEditorialResolution
): TranscriptDossier {
  const now = new Date().toISOString();
  const nextClaims = (dossier.claims || []).map((claim) =>
    claim.id === claimId
      ? {
          ...claim,
          resolution: {
            ...resolution,
            resolvedAt: now,
          },
        }
      : claim
  );
  const nextPending = nextClaims
    .filter((c) => c.resolution.status === "unresolved")
    .map((c) => c.claimText);

  return {
    ...dossier,
    claims: nextClaims,
    claimsRequiringVerification: nextPending,
    updatedAt: now,
  };
}
