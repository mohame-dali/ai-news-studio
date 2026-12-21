export type YouTubeDiscoveryInput = {
  storyId: string;
  storyTitle: string;
  facts: string[];
  editorialBeats?: {
    quoi?: string;
    pourquoi?: string;
    pourLaFrance?: string;
  };
  publishedAt?: string;
  windowDaysBefore?: number;
  windowDaysAfter?: number;
  language?: "fr";
  maxResults?: number;
  captionsOnly?: boolean;
};

export interface YouTubeQuotaStatus {
  configured: boolean;
  used: number;
  limit: number;
  remaining: number;
  exhausted: boolean;
  resetsAt: string;
  timezone: "America/Los_Angeles";
}

export interface YouTubeStatusResponse {
  success: boolean;
  configured: boolean;
  quota: YouTubeQuotaStatus;
  whisperAvailable: boolean;
  whisperMaxUploadBytes: number;
  researchOnly: boolean;
}

export interface YouTubeResearchCandidate {
  videoId: string;
  title: string;
  description: string;
  channelId: string;
  channelTitle: string;
  publishedAt: string;
  thumbnailUrl: string;
  watchUrl: string;
  durationSeconds: number;
  durationFormatted: string;
  viewCount: number;
  hasCaptions: boolean;
  relevanceScore: number;
  matchedTerms: string[];
  researchOnly: true;
  embedAllowed: false;
  autoPublishAllowed: false;
  rightsStatus: "reference_only_unverified";
}

export interface YouTubeDiscoveryResult {
  success: boolean;
  storyId: string;
  configured: boolean;
  query: string;
  publishedAfter: string;
  publishedBefore: string;
  maxResults: number;
  captionsOnly: boolean;
  items: YouTubeResearchCandidate[];
  quota?: YouTubeQuotaStatus;
  researchNotice?: string;
  error?: string;
}

export interface SrtCue {
  index: number;
  startSeconds: number;
  endSeconds: number;
  startTimecode: string;
  endTimecode: string;
  text: string;
}

export interface ParsedSrtResponse {
  success: boolean;
  storyId?: string;
  videoId?: string;
  cues: SrtCue[];
  fullText: string;
  cueCount: number;
  totalDurationSeconds: number;
  factMatches?: Array<{ fact: string; matchedCueIndices: number[] }>;
  error?: string;
}

export interface WhisperTranscriptionResponse {
  success: boolean;
  storyId?: string;
  language: string;
  fileName: string;
  fileSizeBytes: number;
  transcriptText: string;
  cues: SrtCue[];
  srtRaw?: string;
  durationSeconds: number;
  error?: string;
}

export async function fetchYouTubeResearchStatus(): Promise<YouTubeStatusResponse> {
  const res = await fetch("/api/youtube/status");
  if (!res.ok) {
    const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(errBody?.error || `Statut YouTube indisponible (HTTP ${res.status}).`);
  }
  return (await res.json()) as YouTubeStatusResponse;
}

export async function discoverYouTubeResearch(
  input: YouTubeDiscoveryInput
): Promise<YouTubeDiscoveryResult> {
  const res = await fetch("/api/youtube/discover", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const payload = (await res.json().catch(() => null)) as YouTubeDiscoveryResult | null;
  if (!payload) {
    throw new Error(`Réponse YouTube invalide (HTTP ${res.status}).`);
  }
  return payload;
}

export async function parseYouTubeSrtTranscript(params: {
  storyId?: string;
  videoId?: string;
  srtContent: string;
  facts?: string[];
}): Promise<ParsedSrtResponse> {
  const res = await fetch("/api/youtube/transcript/parse-srt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const payload = (await res.json().catch(() => null)) as ParsedSrtResponse | null;
  if (!res.ok || !payload?.success) {
    throw new Error(payload?.error || `Erreur d'analyse SRT (HTTP ${res.status}).`);
  }
  return payload;
}

export async function transcribeMediaWithLocalWhisper(params: {
  file: File;
  language?: string;
  storyId?: string;
}): Promise<WhisperTranscriptionResponse> {
  const formData = new FormData();
  formData.append("file", params.file);
  if (params.language) {
    formData.append("language", params.language);
  }
  if (params.storyId) {
    formData.append("storyId", params.storyId);
  }

  const res = await fetch("/api/youtube/transcript/whisper", {
    method: "POST",
    body: formData,
  });
  const payload = (await res.json().catch(() => null)) as WhisperTranscriptionResponse | null;
  if (!res.ok || !payload?.success) {
    throw new Error(
      payload?.error || `Erreur de transcription locale Whisper (HTTP ${res.status}).`
    );
  }
  return payload;
}
