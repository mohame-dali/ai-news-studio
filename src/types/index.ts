import { z } from "zod";

export const cameraMovementsEnum = z.enum([
  "none",
  "pan-left",
  "pan-right",
  "pan-up",
  "pan-down",
  "zoom-in",
  "zoom-out",
  "zoom-rotate-left",
  "zoom-rotate-right",
  "zoom-out-rotate-left",
  "zoom-out-rotate-right",
]);

export type CameraMovement = z.infer<typeof cameraMovementsEnum>;

export const moodEnum = z.enum([
  "mellow",
  "sad",
  "dramatic",
  "neutral",
  "hopeful",
  "upbeat",
]);

export type Mood = z.infer<typeof moodEnum>;

export const textPlacementEnum = z.enum(["top", "middle", "bottom"]);
export type TextPlacement = z.infer<typeof textPlacementEnum>;

export const locationSchema = z.object({
  lat: z.number(),
  lon: z.number(),
  stillTime: z.number().optional(),
  zoomStart: z.number().optional(),
  zoomEnd: z.number().optional(),
  rotation: z.number().optional(),
});

export type LocationType = z.infer<typeof locationSchema>;

export const videoAssetSchema = z.object({
  id: z.string(),
  assetType: z.enum(["audio", "video"]).optional(),
  displays: z.number().optional(),
  duration: z.number().optional(),
  title: z.string(),
  streamUrls: z.object({
    hls: z.string().url().nullable().optional(),
    hds: z.string().url().nullable().optional(),
    mp4: z.string().url().nullable().optional(),
    pseudostreaming: z.array(z.string().url()).optional().nullable(),
  }),
});

export type VideoAssetType = z.infer<typeof videoAssetSchema>;

export const hotspotSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  x_norm: z.number().optional(),
  y_norm: z.number().optional(),
  width_norm: z.number().optional(),
  height_norm: z.number().optional(),
});

export type HotspotType = z.infer<typeof hotspotSchema>;

export const sizeSchema = z.object({
  width: z.number(),
  height: z.number(),
});

export const imageAssetSchema = z.object({
  id: z.string(),
  size: sizeSchema,
  url: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
});

export const blurRegionSchema = z.object({
  x: z.number(), // normalized 0..1 (relative to image/video width)
  y: z.number(), // normalized 0..1 (relative to image/video height)
  w: z.number(), // normalized 0..1
  h: z.number(), // normalized 0..1
});

export type BlurRegion = z.infer<typeof blurRegionSchema>;

export const mediaRightsAuditSchema = z.object({
  mediaId: z.string(),
  mediaUrl: z.string().optional(),
  source: z.string(),
  license: z.string(),
  validatedAt: z.string(),
  validatedBy: z.string(),
  hash: z.string(),
});

export type MediaRightsAudit = z.infer<typeof mediaRightsAuditSchema>;

export const customAudioSchema = z.object({
  id: z.string().optional(),
  src: z.string().optional(),
  name: z.string().optional(),
  duration: z.number().positive().optional(),
  length: z.number().optional(),
  type: z.string().optional(),
  volume: z.number().optional(),
  mimeType: z.string().optional(),
});

export type CustomAudioType = z.infer<typeof customAudioSchema>;

export const editorialEpistemicStatusEnum = z.enum([
  "confirmed_fact",
  "official_explanation",
  "expert_interpretation",
  "correlation",
  "hypothesis",
  "disputed_or_unknown",
]);
export type EditorialEpistemicStatus = z.infer<typeof editorialEpistemicStatusEnum>;

export const sourceTierEnum = z.enum([
  "official",
  "independent_press",
  "press",
  "licensed_api",
  "rss_feed",
  "aggregator",
]);

export type SourceTier = z.infer<typeof sourceTierEnum>;

export const extractedFactSchema = z.object({
  id: z.string().optional(),
  fact: z.string(),
  who: z.string().optional(),
  where: z.string().optional(),
  when: z.string().optional(),
  number: z.string().optional(),
  date: z.string().optional(),
  numbers: z.array(z.string()).optional(),
  quote: z.string().optional(),
  sourceId: z.string().optional(),
  sourceTitle: z.string().optional(),
  sourceTier: sourceTierEnum.optional(),
  epistemicStatus: editorialEpistemicStatusEnum.optional(),
});

export type PersistedExtractedFact = z.infer<typeof extractedFactSchema>;

export const sourceAccessStatusEnum = z.enum([
  "readable",
  "paywalled",
  "partial_rss",
  "official",
  "api_fulltext",
]);

export type SourceAccessStatus = z.infer<typeof sourceAccessStatusEnum>;

export const scriptQualityCheckSchema = z.object({
  hookStrength: z.number().min(0).max(100),
  factualDensity: z.number().min(0).max(100),
  unsupportedClaims: z.number().int().nonnegative(),
  vagueLanguage: z.number().int().nonnegative(),
  readability: z.number().min(0).max(100),
  contextCoverage: z.number().min(0).max(100),
  warnings: z.array(z.string()),
});

export type ScriptQualityCheck = {
  hookStrength: number;
  factualDensity: number;
  unsupportedClaims: number;
  vagueLanguage: number;
  readability: number;
  contextCoverage: number;
  warnings: string[];
};

export const aiVisualStatusEnum = z.enum(["pending_review", "approved", "rejected"]);
export type AiVisualStatus = z.infer<typeof aiVisualStatusEnum>;

export const aiProvenanceSidecarSchema = z.object({
  schemaVersion: z
    .union([z.literal("1.0"), z.literal(1)])
    .transform((v): "1.0" => (v === 1 ? "1.0" : v)),
  mediaId: z.string(),
  provider: z.literal("generated").optional().default("generated"),
  generatorProvider: z.string(),
  provenance: z.literal("AI_RECONSTRUCTION"),
  digitalSourceType: z.string().optional(),
  visualStatus: aiVisualStatusEnum,
  disclosureLabel: z.string().min(1).default("Reconstitution visuelle"),
  promptSummary: z.string(),
  createdAt: z.string(),
  assetUrl: z.string(),
  sidecarUrl: z.string().optional(),
  imageSha256: z.string().optional(),
  seed: z.number().optional(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  editorialUseAllowed: z.boolean(),
  generatedByAi: z.boolean().optional(),
  aiReviewedAt: z.string().optional(),
  aiReviewedBy: z.string().optional(),
  documentaryCertificationAllowed: z.literal(false),
});

export type AiProvenanceSidecar = z.infer<typeof aiProvenanceSidecarSchema>;

export const mediaFitScoreSchema = z.object({
  score: z.number().min(0).max(100),
  accepted: z.boolean(),
  keywordScore: z.number().min(0).max(100),
  aspectScore: z.number().min(0).max(100),
  resolutionScore: z.number().min(0).max(100),
  editorialEligible: z.boolean(),
  reasons: z.array(z.string()),
});

export type MediaFitScore = z.infer<typeof mediaFitScoreSchema>;

export const mediaCategoryEnum = z.enum([
  "documentary_archival",
  "thematic_stock",
  "explanatory_illustration",
  "map_or_data_viz",
  "ai_reconstruction",
]);
export type MediaCategory = z.infer<typeof mediaCategoryEnum>;

export const mediaRightsUiStateEnum = z.enum([
  "verified_permitted",
  "requires_review",
  "rejected",
  "missing_license",
]);
export type MediaRightsUiState = z.infer<typeof mediaRightsUiStateEnum>;

export const visualRecommendationStatusEnum = z.enum([
  "pending",
  "accepted",
  "rejected",
  "manual_override",
  "restored",
]);
export type VisualRecommendationStatus = z.infer<typeof visualRecommendationStatusEnum>;

export const segmentVisualControlSchema = z.object({
  recommendationStatus: visualRecommendationStatusEnum.default("pending"),
  rejectionReason: z.string().optional(),
  updatedAt: z.string().optional(),
  manualSceneProtected: z.boolean().optional(),
  manualMediaProtected: z.boolean().optional(),
  retainedMediaUrl: z.string().optional(),
  retainedSceneType: z.string().optional(),
  appliedSceneType: z.string().optional(),
});
export type SegmentVisualControlState = z.infer<typeof segmentVisualControlSchema>;

export const mediaEvidenceScoresSchema = z.object({
  entityRelevance: z.number().min(0).max(100),
  eventSubjectRelevance: z.number().min(0).max(100),
  geographicRelevance: z.number().min(0).max(100),
  temporalRelevance: z.number().min(0).max(100),
  visualRequirementCompatibility: z.number().min(0).max(100),
  documentarySuitability: z.number().min(0).max(100),
  aspectRatioFit: z.number().min(0).max(100),
  resolutionUsability: z.number().min(0).max(100),
  rightsProvenanceScore: z.number().min(0).max(100),
  deduplicationPenalty: z.number().min(0).max(100),
});
export type MediaEvidenceScores = z.infer<typeof mediaEvidenceScoresSchema>;

export const mediaEvidenceEvaluationSchema = z.object({
  overallScore: z.number().min(0).max(100),
  accepted: z.boolean(),
  mediaCategory: mediaCategoryEnum,
  requiresDocumentaryProof: z.boolean(),
  isThematicIllustrationOnly: z.boolean(),
  editorialEligible: z.boolean(),
  hasVerifiedRights: z.boolean(),
  scores: mediaEvidenceScoresSchema,
  matchedEntities: z.array(z.string()),
  matchedLocation: z.string().optional(),
  conflictingLocation: z.string().optional(),
  matchedPeriod: z.string().optional(),
  conflictingPeriod: z.string().optional(),
  deduplicatedFromUrl: z.string().optional(),
  isDuplicateWarning: z.boolean().optional(),
  intentionalContinuity: z.boolean().optional(),
  warnings: z.array(z.string()),
  reasons: z.array(z.string()),
  advisoryOnly: z.boolean().default(true),
});
export type MediaEvidenceEvaluation = z.infer<typeof mediaEvidenceEvaluationSchema>;

export const editionMediaDeduplicationWarningSchema = z.object({
  segmentId: z.string(),
  storyId: z.string().optional(),
  assetKey: z.string(),
  mediaUrl: z.string(),
  kind: z.enum(["exact_duplicate", "near_duplicate", "no_alternative_available", "intentional_continuity"]),
  message: z.string(),
  replacedWithAlternative: z.boolean(),
});
export type EditionMediaDeduplicationWarning = z.infer<typeof editionMediaDeduplicationWarningSchema>;

export const editorialCausalLinkSchema = z.object({
  label: z.string(),
  status: editorialEpistemicStatusEnum,
  mechanism: z.string(),
  supportingFactIds: z.array(z.string()),
  sourceIds: z.array(z.string()),
  attributedTo: z.string().optional(),
  isPlainExplanation: z.boolean(),
});
export type EditorialCausalLink = z.infer<typeof editorialCausalLinkSchema>;

export const editorialImpactedGroupSchema = z.object({
  group: z.string(),
  impactType: z.enum(["economic", "social", "institutional", "practical"]),
  description: z.string(),
  supported: z.boolean(),
  figuresOrDates: z.array(z.string()),
  factIds: z.array(z.string()),
  sourceIds: z.array(z.string()),
});
export type EditorialImpactedGroup = z.infer<typeof editorialImpactedGroupSchema>;

export const editorialQuestionEvaluationSchema = z.object({
  questionKey: z.enum([
    "what_happened",
    "why_happened",
    "how_mechanism_works",
    "who_is_responsible",
    "who_is_affected",
    "practical_change",
    "why_it_matters",
    "not_immediately_obvious",
    "what_remains_uncertain",
    "what_happens_next",
  ]),
  question: z.string(),
  relevant: z.boolean(),
  answered: z.boolean(),
  reason: z.string(),
  summary: z.string().optional(),
  factIds: z.array(z.string()),
});
export type EditorialQuestionEvaluation = z.infer<typeof editorialQuestionEvaluationSchema>;

export const editorialNarrativeBeatRoleEnum = z.enum([
  "HOOK",
  "WHAT_HAPPENED",
  "CONTEXT",
  "WHY_HOW",
  "WHO_IS_AFFECTED",
  "CONCRETE_IMPACT",
  "QUOTES",
  "WHAT_HAPPENS_NEXT",
  "VIGILANCE",
]);
export type EditorialNarrativeBeatRole = z.infer<typeof editorialNarrativeBeatRoleEnum>;

export const directorRhythmPatternEnum = z.enum([
  "geo-lead",
  "fact-punch",
  "context-bridge",
  "impact-stat",
  "quote-proof",
]);
export type DirectorRhythmPattern = z.infer<typeof directorRhythmPatternEnum>;

export const directorMapFocusSchema = z.object({
  locationLabel: z.string().min(1),
  countryOrRegion: z.string().min(1),
  routeTarget: z.string().optional(),
});
export type DirectorMapFocus = z.infer<typeof directorMapFocusSchema>;

export const directorPressCardSchema = z.object({
  publisher: z.string().min(1),
  dateLabel: z.string().min(1),
  headline: z.string().min(1),
  excerpt: z.string().optional(),
  highlightWords: z.array(z.string()),
});
export type DirectorPressCard = z.infer<typeof directorPressCardSchema>;

export const directorPullQuoteSchema = z.object({
  quote: z.string().min(1),
  speaker: z.string().optional(),
  sourceLabel: z.string().optional(),
});
export type DirectorPullQuote = z.infer<typeof directorPullQuoteSchema>;

export const directorKeyStatCardSchema = z.object({
  value: z.string().min(1),
  label: z.string().min(1),
  source: z.string().optional(),
});
export type DirectorKeyStatCard = z.infer<typeof directorKeyStatCardSchema>;

export const segmentDirectorCueSchema = z.object({
  geoAnchor: z.string().optional(),
  geoBridge: z.string().optional(),
  impactTag: z.string().optional(),
  keyStatCard: directorKeyStatCardSchema.optional(),
  kineticWords: z.array(z.string()).max(3),
  mapFocus: directorMapFocusSchema.optional(),
  pressCard: directorPressCardSchema.optional(),
  pullQuote: directorPullQuoteSchema.optional(),
  rhythmPattern: directorRhythmPatternEnum,
});
export type SegmentDirectorCue = z.infer<typeof segmentDirectorCueSchema>;

export const editorialNarrativeBeatPlanSchema = z.object({
  role: editorialNarrativeBeatRoleEnum,
  label: z.string(),
  summary: z.string(),
  targetWords: z.number().int().positive(),
  factIds: z.array(z.string()),
  sourceIds: z.array(z.string()),
  uncertaintyNote: z.string().optional(),
  directorCue: segmentDirectorCueSchema.optional(),
});
export type EditorialNarrativeBeatPlan = z.infer<typeof editorialNarrativeBeatPlanSchema>;

export const hybridEditorialFormatModeEnum = z.enum(["AUTO", "DAILY_NEWS", "EXPLAINER"]);
export type HybridEditorialFormatMode = z.infer<typeof hybridEditorialFormatModeEnum>;

export const resolvedStoryFormatEnum = z.enum(["DAILY_NEWS", "EXPLAINER"]);
export type ResolvedStoryFormat = z.infer<typeof resolvedStoryFormatEnum>;

export const editionBroadcastStyleEnum = z.enum([
  "TOP_5_24H",
  "ONE_MINUTE_BRIEF",
  "DEEP_EXPLAINER",
]);
export type EditionBroadcastStyle = z.infer<typeof editionBroadcastStyleEnum>;

export const storyFormatDecisionSignalsSchema = z.object({
  storyImportance: z.number().min(0).max(100),
  noveltyUrgency: z.number().min(0).max(100),
  sourceDepthReliability: z.number().min(0).max(100),
  independentFactCount: z.number().int().nonnegative(),
  explanatoryComplexity: z.number().min(0).max(100),
  verifiedCausalMechanisms: z.number().int().nonnegative(),
  affectedGroupsCount: z.number().int().nonnegative(),
  uncertaintyOrContradictions: z.number().min(0).max(100),
  usefulContextScore: z.number().min(0).max(100),
  editorialValueFit: z.number().min(0).max(100),
});
export type StoryFormatDecisionSignals = z.infer<typeof storyFormatDecisionSignalsSchema>;

export const storyFormatDecisionSchema = z.object({
  selectedMode: hybridEditorialFormatModeEnum,
  recommendedFormat: resolvedStoryFormatEnum,
  resolvedFormat: resolvedStoryFormatEnum,
  reason: z.string(),
  criteriaSummary: z.array(z.string()),
  confidence: z.number().min(0).max(100),
  signals: storyFormatDecisionSignalsSchema,
});
export type StoryFormatDecision = z.infer<typeof storyFormatDecisionSchema>;

export const editorialReasoningAnalysisSchema = z.object({
  centralStory: z.object({
    mainEvent: z.string(),
    mostImportantFact: z.string(),
    mostImportantFactId: z.string(),
    actorsAndInstitutions: z.array(z.string()),
    centralIssueOrTension: z.string(),
    keyChangeVsPriorSituation: z.string(),
  }),
  background: z.object({
    priorEventsOrDecisions: z.array(z.string()),
    legalOrInstitutionalContext: z.array(z.string()),
    contextRequiredForComprehension: z.string(),
    contextCompleteness: z.enum(["complete", "partial", "minimal"]),
    missingContextNotes: z.array(z.string()),
  }),
  causalAnalysis: z.object({
    links: z.array(editorialCausalLinkSchema),
    unknownOrDisputedCauses: z.array(z.string()),
    plainMechanismSummary: z.string(),
  }),
  consequencesAndImpact: z.object({
    affectedGroups: z.array(editorialImpactedGroupSchema),
    figuresAndDeadlines: z.array(z.string()),
    mechanismToPublicImpact: z.string(),
    impactLimitationsNote: z.string().optional(),
  }),
  overlookedDimension: z.object({
    angle: z.string().optional(),
    angleType: z
      .enum([
        "announcement_vs_implementation",
        "short_vs_long_term",
        "indirect_consequence",
        "claims_vs_facts_gap",
        "none_grounded",
      ])
      .default("none_grounded"),
    explanation: z.string(),
    factIds: z.array(z.string()),
    grounded: z.boolean(),
  }),
  uncertaintyAndNextSteps: z.object({
    unconfirmedPoints: z.array(z.string()),
    contradictions: z.array(z.string()),
    missingEvidence: z.array(z.string()),
    pendingDecisionsOrDeadlines: z.array(z.string()),
    nextStepsSummary: z.string(),
  }),
  selectedQuestions: z.array(editorialQuestionEvaluationSchema),
  narrativePlan: z.object({
    recommendedAngle: z.string(),
    recommendedFormatHint: z.enum(["DAILY_NEWS", "EXPLAINER"]),
    explanatoryPotential: z.number().min(0).max(100),
    isBreakingLimitedUpdate: z.boolean(),
    formatDecision: storyFormatDecisionSchema.optional(),
    beats: z.array(editorialNarrativeBeatPlanSchema),
    hookAngles: z.array(z.string()),
  }),
  evidenceGaps: z.array(z.string()),
  traceableFacts: z.array(extractedFactSchema),
});
export type EditorialReasoningAnalysis = z.infer<typeof editorialReasoningAnalysisSchema>;

export const editorialValueFindingsSchema = z.object({
  missingInformation: z.array(z.string()),
  unsupportedInformation: z.array(z.string()),
  unnecessaryInformation: z.array(z.string()),
  repetitiveInformation: z.array(z.string()),
  usefulExplanatoryInformation: z.array(z.string()),
});
export type EditorialValueFindings = z.infer<typeof editorialValueFindingsSchema>;

export const editorialValueAssessmentSchema = z.object({
  informationValue: z.number().min(0).max(100),
  contextualValue: z.number().min(0).max(100),
  explanatoryValue: z.number().min(0).max(100),
  practicalValue: z.number().min(0).max(100),
  analyticalValue: z.number().min(0).max(100),
  clarity: z.number().min(0).max(100),
  evidenceQuality: z.number().min(0).max(100),
  overallScore: z.number().min(0).max(100),
  depthClassification: z.enum([
    "deep_explainer",
    "standard_brief",
    "short_update_limited_depth",
  ]),
  findings: editorialValueFindingsSchema,
  warnings: z.array(z.string()),
});
export type EditorialValueAssessment = z.infer<typeof editorialValueAssessmentSchema>;

export const editorialIntelligenceBundleSchema = z.object({
  version: z.literal("p3.1"),
  analyzedAt: z.string(),
  sourceHierarchyUsed: z.array(z.string()),
  generatorMode: z.enum(["ollama", "deterministic"]),
  fallbackUsed: z.boolean(),
  fallbackReason: z.string().optional(),
  validationIssues: z.array(z.string()),
  reasoning: editorialReasoningAnalysisSchema,
  valueAssessment: editorialValueAssessmentSchema,
});
export type EditorialIntelligenceBundle = z.infer<typeof editorialIntelligenceBundleSchema>;

export const broadcastCraftReportSchema = z.object({
  oralWriting: z.object({
    totalSentences: z.number().int().nonnegative(),
    shortSentenceRatio: z.number(),
    avgSentenceWords: z.number(),
    longSentencesCount: z.number().int().nonnegative(),
    passiveVoiceMatches: z.array(z.string()),
    bannedIntroHits: z.array(z.string()),
    bannedOutroHits: z.array(z.string()),
  }),
  humanAngle: z.object({
    hasConcreteHumanAnchor: z.boolean(),
    matchedAnchors: z.array(z.string()),
    institutionalOnlyRisk: z.boolean(),
  }),
  directing: z.object({
    hookWordCount: z.number().int().nonnegative(),
    hookEstimatedSec: z.number(),
    hookTooSlow: z.boolean(),
    maxConsecutiveSameVisual: z.number().int().nonnegative(),
    repeatedVisualType: z.string().optional(),
    monotonousVisualRun: z.boolean(),
    longStaticBeatsCount: z.number().int().nonnegative(),
    weakOutroDetected: z.boolean(),
  }),
  directives: z.array(
    z.object({
      category: z.enum(["oralite", "humain", "realisation"]),
      severity: z.enum(["warning", "info"]),
      message: z.string(),
    })
  ),
});

export type BroadcastCraftReportMetadata = z.infer<typeof broadcastCraftReportSchema>;

export const scriptRichnessReportSchema = z.object({
  wordCount: z.number().int().nonnegative(),
  sentenceCount: z.number().int().nonnegative(),
  mattr: z.number(),
  mtld: z.number(),
  kandelMoles: z.number(),
  avgSentenceWords: z.number(),
  lexicalRichnessScore: z.number(),
  repeated2Grams: z.array(z.object({ ngram: z.string(), count: z.number().int().nonnegative() })),
  repeated3Grams: z.array(z.object({ ngram: z.string(), count: z.number().int().nonnegative() })),
  repeated4Grams: z.array(z.object({ ngram: z.string(), count: z.number().int().nonnegative() })),
  repeatedOpenings: z.array(z.object({ opening: z.string(), count: z.number().int().nonnegative() })),
  maxCrossSlotJaccard: z.number(),
  flaggedCrossSlotPairs: z.array(
    z.object({
      slotA: z.string(),
      slotB: z.string(),
      jaccardSimilarity: z.number(),
    })
  ),
  styleLintIssues: z.array(
    z.object({
      ruleId: z.string(),
      message: z.string(),
      severity: z.enum(["error", "warning", "info"]),
      snippet: z.string().optional(),
    })
  ),
  styleLintPassed: z.boolean(),
  polishTriggered: z.boolean(),
  polishApplied: z.boolean(),
  polishRejectedReason: z.string().optional(),
  factualDriftFlags: z.array(z.string()),
  temporalWarnings: z.array(z.string()),
  contradictionsDetected: z.array(z.string()),
  editorialNotesCount: z.number().int().nonnegative(),
  backgroundContextUsed: z.boolean().optional(),
  backgroundContext: z
    .array(
      z.object({
        title: z.string(),
        extract: z.string(),
        pageUrl: z.string(),
        sourceType: z.literal("background_context"),
        retrievedAt: z.string(),
      })
    )
    .optional(),
  broadcastCraft: broadcastCraftReportSchema.optional(),
});

export type ScriptRichnessReportMetadata = z.infer<typeof scriptRichnessReportSchema>;

export const tabSourceMetadataSchema = z.object({
  facts: z.array(extractedFactSchema).optional(),
  extractedAt: z.string().optional(),
  sourceTitle: z.string().optional(),
  sourceUrl: z.string().optional(),
  accessStatus: sourceAccessStatusEnum.optional(),
  canonicalPublisher: z.string().optional(),
  independentSourceCount: z.number().int().positive().optional(),
  scriptQuality: scriptQualityCheckSchema.optional(),
  editorialIntelligence: editorialIntelligenceBundleSchema.optional(),
  scriptRichness: scriptRichnessReportSchema.optional(),
});

export type TabSourceMetadata = z.infer<typeof tabSourceMetadataSchema>;

export const mediaProviderIdEnum = z.enum([
  "pixabay",
  "unsplash",
  "europeana",
  "openverse",
  "wikimedia",
  "nasa",
  "pexels",
  "internet_archive",
  "eu_av_portal",
  "dvids",
  "generated",
]);

export type MediaProviderId = z.infer<typeof mediaProviderIdEnum>;

export const editorialLayoutModeEnum = z.enum(["classic-bottom", "broadcast-split"]);
export type EditorialLayoutMode = z.infer<typeof editorialLayoutModeEnum>;

export type MediaAsset = {
  provider: MediaProviderId;
  mediaId: string;
  url: string;
  localPath?: string;
  license: string;
  attribution: string;
  sourceUrl: string;
  mediaType?: "image" | "video";
  durationSec?: number;
  clipStartSec?: number;
  posterUrl?: string;
  editorialUseAllowed: boolean;
  virin?: string;
  nonEndorsementDisclaimer?: string;
  stateOfficialSource?: boolean;
  provenance?: "VERIFIED_PRESS" | "PUBLIC_DATA" | "ORIGINAL_GRAPHIC" | "AI_RECONSTRUCTION";
  generatedByAi?: boolean;
  visualStatus?: AiVisualStatus;
  aiReviewedAt?: string;
  aiReviewedBy?: string;
  provenanceSidecarUrl?: string;
  imageSha256?: string;
  sidecarImageSha256?: string;
  promptSummary?: string;
  aiGeneratorProvider?: string;
  aiTypeLabel?: "Illustration générée par IA" | "Reconstitution visuelle";
  disclosureLabel?: string;
  stylePreset?: "editorial_illustration" | "photorealistic_editorial_reconstruction";
  fitScore?: number;
  publishedAt?: string;
  capturedAt?: string;
  retrievedAt?: string;
  tags?: string[];
  locationHint?: string;
  mediaCategory?: MediaCategory;
  mediaEvaluation?: MediaEvidenceEvaluation;
  artist?: string;
  downloadLocationUrl?: string;
  isGenericStock?: boolean;
};

export const mediaAssetDescriptorSchema = z.object({
  provider: mediaProviderIdEnum,
  mediaId: z.string(),
  url: z.string(),
  localPath: z.string().optional(),
  license: z.string(),
  attribution: z.string(),
  sourceUrl: z.string(),
  mediaType: z.enum(["image", "video"]).optional(),
  durationSec: z.number().nonnegative().optional(),
  clipStartSec: z.number().nonnegative().optional(),
  posterUrl: z.string().optional(),
  editorialUseAllowed: z.boolean(),
  virin: z.string().optional(),
  nonEndorsementDisclaimer: z.string().optional(),
  stateOfficialSource: z.boolean().optional(),
  provenance: z
    .enum(["VERIFIED_PRESS", "PUBLIC_DATA", "ORIGINAL_GRAPHIC", "AI_RECONSTRUCTION"])
    .optional(),
  generatedByAi: z.boolean().optional(),
  visualStatus: aiVisualStatusEnum.optional(),
  aiReviewedAt: z.string().optional(),
  aiReviewedBy: z.string().optional(),
  provenanceSidecarUrl: z.string().optional(),
  imageSha256: z.string().optional(),
  sidecarImageSha256: z.string().optional(),
  promptSummary: z.string().optional(),
  aiGeneratorProvider: z.string().optional(),
  aiTypeLabel: z.enum(["Illustration générée par IA", "Reconstitution visuelle"]).optional(),
  disclosureLabel: z.string().optional(),
  stylePreset: z
    .enum(["editorial_illustration", "photorealistic_editorial_reconstruction"])
    .optional(),
  fitScore: z.number().min(0).max(100).optional(),
  publishedAt: z.string().optional(),
  capturedAt: z.string().optional(),
  retrievedAt: z.string().optional(),
  tags: z.array(z.string()).optional(),
  locationHint: z.string().optional(),
  mediaCategory: mediaCategoryEnum.optional(),
  mediaEvaluation: mediaEvidenceEvaluationSchema.optional(),
  artist: z.string().optional(),
  downloadLocationUrl: z.string().optional(),
  isGenericStock: z.boolean().optional(),
});

export const imageSchema = z.object({
  type: z.literal("image"),
  byline: z.string().optional(),
  author: z.string().optional(),
  description: z.string().optional(),
  imageAsset: imageAssetSchema,
  url: z.string(),
  hotspot: hotspotSchema.optional(),
  license: z.string().optional(),
  licenseUrl: z.string().optional(),
  licenseValidated: z.boolean().optional(),
  source: z.string().optional(),
  provider: mediaProviderIdEnum.optional(),
  mediaId: z.string().optional(),
  sourceUrl: z.string().optional(),
  localPath: z.string().optional(),
  editorialUseAllowed: z.boolean().optional(),
  virin: z.string().optional(),
  nonEndorsementDisclaimer: z.string().optional(),
  stateOfficialSource: z.boolean().optional(),
  provenance: z
    .enum(["VERIFIED_PRESS", "PUBLIC_DATA", "ORIGINAL_GRAPHIC", "AI_RECONSTRUCTION"])
    .optional(),
  generatedByAi: z.boolean().optional(),
  visualStatus: aiVisualStatusEnum.optional(),
  aiReviewedAt: z.string().optional(),
  aiReviewedBy: z.string().optional(),
  provenanceSidecarUrl: z.string().optional(),
  imageSha256: z.string().optional(),
  sidecarImageSha256: z.string().optional(),
  promptSummary: z.string().optional(),
  aiGeneratorProvider: z.string().optional(),
  aiTypeLabel: z.enum(["Illustration générée par IA", "Reconstitution visuelle"]).optional(),
  disclosureLabel: z.string().optional(),
  stylePreset: z
    .enum(["editorial_illustration", "photorealistic_editorial_reconstruction"])
    .optional(),
  fitScore: z.number().min(0).max(100).optional(),
  publishedAt: z.string().optional(),
  capturedAt: z.string().optional(),
  retrievedAt: z.string().optional(),
  tags: z.array(z.string()).optional(),
  locationHint: z.string().optional(),
  mediaCategory: mediaCategoryEnum.optional(),
  mediaEvaluation: mediaEvidenceEvaluationSchema.optional(),
  artist: z.string().optional(),
  downloadLocationUrl: z.string().optional(),
  isGenericStock: z.boolean().optional(),
  blurRegions: z.array(blurRegionSchema).optional(),
  rightsAudit: mediaRightsAuditSchema.optional(),
});

export type ImageType = z.infer<typeof imageSchema>;

export const videoSchema = z.object({
  type: z.literal("video"),
  changedId: z.string().optional(),
  description: z.string().optional(),
  videoAsset: videoAssetSchema,
  startFrom: z.number().optional(),
  endAt: z.number().optional(),
  durationSec: z.number().nonnegative().optional(),
  posterUrl: z.string().optional(),
  byline: z.string().optional(),
  author: z.string().optional(),
  url: z.string(),
  license: z.string().optional(),
  licenseUrl: z.string().optional(),
  licenseValidated: z.boolean().optional(),
  source: z.string().optional(),
  provider: mediaProviderIdEnum.optional(),
  mediaId: z.string().optional(),
  sourceUrl: z.string().optional(),
  localPath: z.string().optional(),
  editorialUseAllowed: z.boolean().optional(),
  clipStartSec: z.number().nonnegative().optional(),
  virin: z.string().optional(),
  nonEndorsementDisclaimer: z.string().optional(),
  stateOfficialSource: z.boolean().optional(),
  provenance: z
    .enum(["VERIFIED_PRESS", "PUBLIC_DATA", "ORIGINAL_GRAPHIC", "AI_RECONSTRUCTION"])
    .optional(),
  generatedByAi: z.boolean().optional(),
  visualStatus: aiVisualStatusEnum.optional(),
  aiReviewedAt: z.string().optional(),
  aiReviewedBy: z.string().optional(),
  provenanceSidecarUrl: z.string().optional(),
  imageSha256: z.string().optional(),
  sidecarImageSha256: z.string().optional(),
  promptSummary: z.string().optional(),
  aiGeneratorProvider: z.string().optional(),
  aiTypeLabel: z.enum(["Illustration générée par IA", "Reconstitution visuelle"]).optional(),
  disclosureLabel: z.string().optional(),
  stylePreset: z
    .enum(["editorial_illustration", "photorealistic_editorial_reconstruction"])
    .optional(),
  fitScore: z.number().min(0).max(100).optional(),
  publishedAt: z.string().optional(),
  capturedAt: z.string().optional(),
  retrievedAt: z.string().optional(),
  tags: z.array(z.string()).optional(),
  locationHint: z.string().optional(),
  mediaCategory: mediaCategoryEnum.optional(),
  mediaEvaluation: mediaEvidenceEvaluationSchema.optional(),
  artist: z.string().optional(),
  downloadLocationUrl: z.string().optional(),
  isGenericStock: z.boolean().optional(),
  blurRegions: z.array(blurRegionSchema).optional(),
  rightsAudit: mediaRightsAuditSchema.optional(),
});

export type VideoType = z.infer<typeof videoSchema>;

export const mapSchema = z.object({
  type: z.literal("map"),
  location: locationSchema,
  byline: z.string().optional(),
  author: z.string().optional(),
  license: z.string().optional(),
  licenseUrl: z.string().optional(),
  licenseValidated: z.boolean().optional(),
  source: z.string().optional(),
  blurRegions: z.array(blurRegionSchema).optional(),
  rightsAudit: mediaRightsAuditSchema.optional(),
});

export type MapType = z.infer<typeof mapSchema>;

export const textSchema = z.object({
  type: z.string(),
  text: z.string(),
  line_id: z.number(),
  who: z.string().optional(),
  start: z.number().optional(),
  end: z.number().optional(),
  displayText: z.string().optional(),
});

export type TextType = z.infer<typeof textSchema>;

export const mediaAssetSchema = z.union([imageSchema, videoSchema, mapSchema]);
export type MediaAssetType = z.infer<typeof mediaAssetSchema>;

export const graphicModeEnum = z.enum(["none", "auto", "number", "quote", "map"]);
export type GraphicMode = z.infer<typeof graphicModeEnum>;

export const sceneProvenanceEnum = z.enum([
  "VERIFIED_PRESS",
  "PUBLIC_DATA",
  "ORIGINAL_GRAPHIC",
  "AI_RECONSTRUCTION",
]);
export type SceneProvenance = z.infer<typeof sceneProvenanceEnum>;

export const editorialFormatIdEnum = z.enum([
  "ACTU_60S",
  "ACTU_DECODEE",
  "HISTOIRE_ACTU",
  // P10 — ACTU_65S existait dans motionConfig mais pas dans cet enum :
  // le format quotidien n'était pas un identifiant de format valide.
  "ACTU_65S",
  "EXPLICATION_150S",
  "LE_JOUR_EN_CLAIR",
]);
export type EditorialFormatId = z.infer<typeof editorialFormatIdEnum>;

export const editorialStylePresetIdEnum = z.enum([
  "le-jour-en-clair",
  "e24-modern",
  "vox_classic",
  "vox_modern",
]);
export type EditorialStylePresetId = z.infer<typeof editorialStylePresetIdEnum>;

export const newsCategoryEnum = z.enum([
  "France",
  "Europe",
  "International",
  "Économie",
  "À ne pas manquer",
]);
export type BroadcastNewsCategory = z.infer<typeof newsCategoryEnum>;

export const editorialBeatsSchema = z.object({
  quoi: z.string(),
  pourquoi: z.string(),
  pourLaFrance: z.string().optional(),
});
export type EditorialBeats = z.infer<typeof editorialBeatsSchema>;

export const segmentSlotTypeEnum = z.enum([
  "HOOK",
  "QUOI",
  "POURQUOI",
  "FRANCE",
  "FLASH",
  "OUTRO",
]);
export type SegmentSlotType = z.infer<typeof segmentSlotTypeEnum>;

const baseSceneFields = {
  provenance: sceneProvenanceEnum,
  sourceLabel: z.string().optional(),
  title: z.string().optional(),
  subtitle: z.string().optional(),
  accentColor: z.string().optional(),
  seed: z.number().optional(),
  sourceFactIds: z.array(z.string()).optional(),
};

export const bigNumberSceneSchema = z.object({
  ...baseSceneFields,
  type: z.literal("big-number"),
  value: z.number().optional(),
  formattedValue: z.string().optional(),
  unit: z.string().optional(),
  badgeLabel: z.string().optional(),
  contextText: z.string().optional(),
  asOfDate: z.string().optional(),
});

export const quoteSceneSchema = z.object({
  ...baseSceneFields,
  type: z.literal("quote"),
  quote: z.string(),
  speaker: z.string().optional(),
  role: z.string().optional(),
  badgeLabel: z.string().optional(),
});

export const mediaRoleEnum = z.enum([
  "documentary-photo",
  "split-comparison",
  "leader-portrait",
]);

export type SceneMediaRole = z.infer<typeof mediaRoleEnum>;

export const offlineMapSceneSchema = z.object({
  ...baseSceneFields,
  type: z.literal("offline-map"),
  location: locationSchema,
  placeName: z.string().optional(),
  countryCode: z.string().optional(),
  regionFocus: z.enum(["france", "europe", "world"]).optional(),
  secondaryLocation: locationSchema.optional(),
  secondaryLabel: z.string().optional(),
  isWorldRoundup: z.boolean().optional(),
  conflictTint: z.boolean().optional(),
  conflictLabel: z.string().optional(),
  dateLabel: z.string().optional(),
  pressCard: directorPressCardSchema.optional(),
  mediaUrl: z.string().optional(),
  photoUrl: z.string().optional(),
  secondaryMediaUrl: z.string().optional(),
  mediaRole: mediaRoleEnum.optional(),
  mediaAttribution: z.string().optional(),
  mediaLicense: z.string().optional(),
  subBeatAssets: z.array(mediaAssetDescriptorSchema).optional(),
  isAiGenerated: z.boolean().optional(),
  aiProvenance: z.string().optional(),
});

export const d3ChartDatumSchema = z.object({
  label: z.string(),
  value: z.number(),
  formattedValue: z.string().optional(),
  highlight: z.boolean().optional(),
  color: z.string().optional(),
  sourceFactId: z.string().optional(),
});

export const sceneCalloutSchema = z.object({
  term: z.string(),
  definition: z.string(),
});

export type SceneCallout = z.infer<typeof sceneCalloutSchema>;

export const d3ChartSceneSchema = z.object({
  ...baseSceneFields,
  type: z.literal("d3-chart"),
  chartKind: z.enum(["bar", "line", "comparison", "timeline"]),
  unit: z.string().optional(),
  data: z.array(d3ChartDatumSchema),
  note: z.string().optional(),
  callout: sceneCalloutSchema.optional(),
  asOfDate: z.string().optional(),
});

export const whiteboardElementSchema = z.object({
  kind: z.enum(["box", "circle", "arrow", "underline", "callout"]),
  label: z.string().optional(),
  xNorm: z.number(),
  yNorm: z.number(),
  wNorm: z.number().optional(),
  hNorm: z.number().optional(),
  toXNorm: z.number().optional(),
  toYNorm: z.number().optional(),
  color: z.string().optional(),
});

export const whiteboardSceneSchema = z.object({
  ...baseSceneFields,
  type: z.literal("whiteboard"),
  headline: z.string().optional(),
  elements: z.array(whiteboardElementSchema),
  paperStyle: z.enum(["warm", "grid", "blueprint"]).optional(),
  callout: sceneCalloutSchema.optional(),
});

export const illustrationLayerSchema = z.object({
  id: z.string(),
  shape: z.enum(["sky", "horizon", "silhouette", "prop", "badge", "caption-tag"]),
  label: z.string().optional(),
  xNorm: z.number(),
  yNorm: z.number(),
  scale: z.number().optional(),
  parallaxSpeed: z.number().optional(),
  color: z.string().optional(),
});

export const layeredIllustrationSceneSchema = z.object({
  ...baseSceneFields,
  type: z.literal("layered-illustration"),
  moodTone: moodEnum.optional(),
  layers: z.array(illustrationLayerSchema),
  pressCard: directorPressCardSchema.optional(),
  photoUrl: z.string().optional(),
  mediaUrl: z.string().optional(),
  secondaryMediaUrl: z.string().optional(),
  mediaRole: mediaRoleEnum.optional(),
  mediaAttribution: z.string().optional(),
  mediaLicense: z.string().optional(),
  subBeatAssets: z.array(mediaAssetDescriptorSchema).optional(),
  isAiGenerated: z.boolean().optional(),
  aiProvenance: z.string().optional(),
});

export const kineticTypeSceneSchema = z.object({
  ...baseSceneFields,
  type: z.literal("kinetic-type"),
  kicker: z.string().optional(),
  headline: z.string(),
  highlightWords: z.array(z.string()).optional(),
  alignment: z.enum(["center", "left"]).optional(),
  worldRoundup: z
    .object({
      badge: z.string().optional(),
      accentNumber: z.string().optional(),
      accentLabel: z.string().optional(),
      dateStamp: z.string().optional(),
      headlines: z.array(z.string()).optional(),
    })
    .optional(),
});

export const actuDirectSceneSchema = z.object({
  ...baseSceneFields,
  type: z.literal("actu-direct"),
  watermark: z.string().optional(),
});

export const newsSceneSpecSchema = z.discriminatedUnion("type", [
  bigNumberSceneSchema,
  quoteSceneSchema,
  offlineMapSceneSchema,
  d3ChartSceneSchema,
  whiteboardSceneSchema,
  layeredIllustrationSceneSchema,
  kineticTypeSceneSchema,
  actuDirectSceneSchema,
]);

export type NewsSceneSpec = z.infer<typeof newsSceneSpecSchema>;

export const renderHotspotSchema = z.object({
  x: z.number(),
  y: z.number(),
  scale: z.number(),
});

export type Hotspot = z.infer<typeof renderHotspotSchema>;

export const renderSpecSchema = z.object({
  startFrom: z.number(),
  endAt: z.number(),
  hotspot: renderHotspotSchema,
  fps: z.number().positive(),
  width: z.number().positive(),
  height: z.number().positive(),
  transitionDuration: z.number().nonnegative(),
  stylePreset: editorialStylePresetIdEnum.optional(),
  editorialLayoutMode: editorialLayoutModeEnum.optional(),
});

export type RenderSpec = z.infer<typeof renderSpecSchema>;

export const audioCueSchema = z.object({
  tabIndex: z.number().int().nonnegative(),
  segmentIndex: z.number().int().nonnegative(),
  segmentId: z.string(),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  duration: z.number().positive(),
  effectiveDuration: z.number().positive(),
  audioDuration: z.number().positive().optional(),
  customAudioSource: z.enum(["tab", "segment"]).optional(),
  tabCustomAudioId: z.string().optional(),
});

export type AudioCue = z.infer<typeof audioCueSchema>;

export const segmentTimelineSchema = z.object({
  segmentId: z.string(),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  audioDuration: z.number().positive().optional(),
  effectiveDuration: z.number().positive(),
});

export type SegmentTimeline = z.infer<typeof segmentTimelineSchema>;

export const timelineSpecSchema = z.object({
  segments: z.array(segmentTimelineSchema),
  audioCues: z.array(audioCueSchema),
});

export type TimelineSpec = z.infer<typeof timelineSpecSchema>;

export const wordCueSchema = z.object({
  word: z.string(),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  confidence: z.number().min(0).max(1),
});

export type WordCue = {
  word: string;
  start: number; // seconds
  end: number;   // seconds
  confidence: number;
};

export const wordTimingSpanSchema = z.object({
  word: z.string(),
  startSec: z.number().nonnegative(),
  endSec: z.number().nonnegative(),
});

export type WordTimingSpan = {
  word: string;
  startSec: number;
  endSec: number;
};

export const alignmentSourceEnum = z.enum([
  "edge_word_boundary",
  "forced_alignment",
  "estimated",
]);

export type AlignmentSource = z.infer<typeof alignmentSourceEnum>;

export const segmentAudioAlignmentSchema = z.object({
  audioDuration: z.number().nonnegative(),
  alignmentSource: alignmentSourceEnum,
  words: z.array(wordCueSchema),
});

export type SegmentAudioAlignment = {
  audioDuration: number;
  alignmentSource: "edge_word_boundary" | "forced_alignment" | "estimated";
  words: WordCue[];
};

export const imageBriefModeEnum = z.enum([
  "data_visual",
  "illustration",
  "reconstitution",
]);
export type ImageBriefMode = z.infer<typeof imageBriefModeEnum>;
export type VisualIntent = ImageBriefMode;

export const mediaOrientationEnum = z.enum(["portrait", "landscape"]);
export type MediaOrientation = z.infer<typeof mediaOrientationEnum>;

export const aspectRatioPresetEnum = z.enum(["9:16", "16:9"]);
export type AspectRatioPreset = z.infer<typeof aspectRatioPresetEnum>;

export const imageStylePresetEnum = z.enum([
  "editorial_illustration",
  "photorealistic_editorial_reconstruction",
]);
export type ImageStylePreset = z.infer<typeof imageStylePresetEnum>;

export const imageBriefSchema = z.object({
  segmentId: z.string(),
  visualMode: imageBriefModeEnum,
  visualIntent: imageBriefModeEnum.optional(),
  stylePreset: imageStylePresetEnum.optional(),
  subject: z.string().optional(),
  subjectSummary: z.string(),
  context: z.string().optional(),
  requiredElements: z.array(z.string()).optional(),
  sourceFactIds: z.array(z.string()).optional(),
  aspectRatio: z.string().optional(),
  bottomSafeAreaReserved: z.boolean().optional(),
  disclosureLabel: z.string().optional(),
  scenePrompt: z.string(),
  styleDirectives: z.array(z.string()),
  forbiddenElements: z.array(z.string()),
  normalizedNarration: z.string(),
  editorialJustification: z.string(),
  groundedBeatType: z.string().optional(),
  generatedAt: z.string(),
});
export type ImageBrief = z.infer<typeof imageBriefSchema>;

export const imageFitCheckSchema = z.object({
  overallFit: z.number().min(0).max(100),
  misleadingRisk: z.number().min(0).max(100),
  hasVisibleTextRisk: z.boolean(),
  needsReview: z.boolean(),
  blocked: z.boolean(),
  reasons: z.array(z.string()),
});
export type ImageFitCheck = z.infer<typeof imageFitCheckSchema>;

export const aiImageCandidateSchema = z.object({
  id: z.string(),
  mediaId: z.string().optional(),
  provider: z.string(),
  url: z.string(),
  prompt: z.string(),
  seed: z.number().optional(),
  rejectionReason: z.string().optional(),
  imageSha256: z.string().optional(),
  sidecarImageSha256: z.string().optional(),
  provenanceSidecarUrl: z.string().optional(),
  sidecarVerified: z.boolean().optional(),
  visualStatus: aiVisualStatusEnum,
  aiTypeLabel: z
    .enum(["Illustration générée par IA", "Reconstitution visuelle"])
    .optional(),
  stylePreset: imageStylePresetEnum.optional(),
  disclosureLabel: z.string().optional(),
  fitCheck: imageFitCheckSchema.optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  license: z.string().optional(),
  source: z.string().optional(),
  attribution: z.string().optional(),
  createdAt: z.string(),
  reviewedAt: z.string().optional(),
  reviewedBy: z.string().optional(),
});
export type AiImageCandidate = z.infer<typeof aiImageCandidateSchema>;

export const visualRequirementIntentEnum = z.enum([
  "documentary_proof",
  "location_context",
  "causal_diagram",
  "quantitative_chart",
  "impact_kpi",
  "verified_quote",
  "conceptual_illustration",
  "epistemic_caution",
]);
export type VisualRequirementIntent = z.infer<typeof visualRequirementIntentEnum>;

export const visualPreferredMediumEnum = z.enum([
  "documentary_media",
  "archival_media",
  "vector_scene",
  "quote_card",
  "kinetic_typography",
  "illustration_scene",
]);
export type VisualPreferredMedium = z.infer<typeof visualPreferredMediumEnum>;

export const visualConflictRecordSchema = z.object({
  kind: z.enum([
    "media_shadowed_by_scene",
    "manual_scene_differs",
    "manual_media_differs",
    "breaking_evidence_caution",
  ]),
  message: z.string(),
  existingSceneType: z.string().optional(),
  suggestedSceneType: z.string().optional(),
});
export type VisualConflictRecord = z.infer<typeof visualConflictRecordSchema>;

export const segmentVisualRequirementSchema = z.object({
  segmentId: z.string(),
  visualIntent: visualRequirementIntentEnum,
  preferredMedium: visualPreferredMediumEnum,
  requiredEntities: z.array(z.string()),
  relevantLocation: z.string().optional(),
  relevantPeriodOrDate: z.string().optional(),
  epistemicStatus: editorialEpistemicStatusEnum.optional(),
  suggestedSceneType: z
    .enum([
      "big-number",
      "quote",
      "offline-map",
      "d3-chart",
      "whiteboard",
      "layered-illustration",
      "kinetic-type",
      "actu-direct",
    ])
    .optional(),
  recommendedScene: newsSceneSpecSchema.optional(),
  searchQueries: z.array(z.string()),
  editorialRationale: z.string(),
  confidenceOrLimitations: z.string().optional(),
  conflict: visualConflictRecordSchema.optional(),
  advisoryOnly: z.boolean().default(true),
});
export type SegmentVisualRequirement = z.infer<typeof segmentVisualRequirementSchema>;

export const storyVisualArchetypeEnum = z.enum([
  "ECONOMY_MARKETS",
  "POLITICAL_INSTITUTIONAL",
  "TECH_SCIENCE_SOCIETY",
  "GEO_INCIDENT",
]);
export type StoryVisualArchetype = z.infer<typeof storyVisualArchetypeEnum>;

export const storyVisualPlanSchema = z.object({
  resolvedFormat: resolvedStoryFormatEnum,
  isBreakingLimitedUpdate: z.boolean(),
  storyArchetype: storyVisualArchetypeEnum.optional(),
  isWorldRoundup: z.boolean().optional(),
  requirements: z.array(segmentVisualRequirementSchema),
  templateSequence: z.array(z.string()),
  diversitySummary: z.object({
    uniqueVisualTypes: z.number().int().nonnegative(),
    consecutiveRepeatWarnings: z.array(z.string()),
    conflictsCount: z.number().int().nonnegative(),
  }),
  editionMediaWarnings: z.array(editionMediaDeduplicationWarningSchema).optional(),
  generatedAt: z.string(),
});
export type StoryVisualPlan = z.infer<typeof storyVisualPlanSchema>;

export const segmentSchema = z.object({
  id: z.union([z.number(), z.string()]),
  mood: moodEnum,
  type: z.string(),
  style: textPlacementEnum,
  text: z.string().optional(),
  texts: z.array(textSchema),
  cameraMovement: cameraMovementsEnum,
  images: z.array(mediaAssetSchema).optional(),
  mainMedia: mediaAssetSchema.optional(),
  subBeatAssets: z.array(mediaAssetDescriptorSchema).optional(),
  customAudio: customAudioSchema.optional(),
  start: z.number().optional(),
  end: z.number().optional(),
  audioDuration: z.number().positive().optional(),
  audioAlignment: segmentAudioAlignmentSchema.optional(),
  wordTimings: z.array(wordTimingSpanSchema).optional(),
  renderSpec: renderSpecSchema.optional(),
  licenseValidated: z.boolean().optional(),
  graphicMode: graphicModeEnum.optional(),
  scene: newsSceneSpecSchema.optional(),
  category: z
    .union([
      newsCategoryEnum,
      z.enum(["france", "europe", "international", "economie", "technologie", "societe"]),
    ])
    .optional(),
  storyNumber: z.number().optional(),
  sourceDate: z.string().optional(),
  editorialBeats: editorialBeatsSchema.optional(),
  slotType: segmentSlotTypeEnum.optional(),
  slotLabel: z.string().optional(),
  hookVariants: z.array(z.string()).optional(),
  sourceFactIds: z.array(z.string()).optional(),
  sourceIds: z.array(z.string()).optional(),
  narrativeRole: editorialNarrativeBeatRoleEnum.optional(),
  repetitionWarning: z.string().optional(),
  blurRegions: z.array(blurRegionSchema).optional(),
  rightsAudit: mediaRightsAuditSchema.optional(),
  rightsAuditHistory: z.array(mediaRightsAuditSchema).optional(),
  imageBrief: imageBriefSchema.optional(),
  aiCandidates: z.array(aiImageCandidateSchema).optional(),
  visualRequirement: segmentVisualRequirementSchema.optional(),
  visualControl: segmentVisualControlSchema.optional(),
  directorCue: segmentDirectorCueSchema.optional(),
});

export type SegmentType = z.infer<typeof segmentSchema>;

export const manuscriptSchema = z.object({
  meta: z.object({
    title: z.string(),
    pubdate: z.string(),
    byline: z.string(),
    articleUrl: z.string().optional(),
    uniqueId: z.string().optional(),
    uniquId: z.string().optional(),
    durationOption: z.enum(["court", "standard", "long"]).optional(),
    editorialFormat: editorialFormatIdEnum.optional(),
    broadcastStyle: editionBroadcastStyleEnum.optional(),
    editorialLayoutMode: editorialLayoutModeEnum.optional(),
    storyFormatMode: hybridEditorialFormatModeEnum.optional(),
    appliedStoryFormat: resolvedStoryFormatEnum.optional(),
    voice: z.string().optional(),
    isSensitive: z.boolean().optional(),
    includeSpokenDisclaimer: z.boolean().optional(),
    editorialNotes: z
      .array(
        z.object({
          id: z.string(),
          kind: z.enum([
            "sensitivity",
            "contradiction",
            "partial_source",
            "rejected_claim",
            "opinion_attribution",
          ]),
          severity: z.enum(["info", "warning"]),
          message: z.string(),
          sourceRef: z.string().optional(),
          createdAt: z.string().optional(),
        })
      )
      .optional(),
    scriptQuality: scriptQualityCheckSchema.optional(),
    editorialIntelligence: editorialIntelligenceBundleSchema.optional(),
    visualPlan: storyVisualPlanSchema.optional(),
    closingSynthesis: z.string().optional(),
    sources: z.array(z.object({ name: z.string(), url: z.string().optional() })).optional(),
    prompt: z.array(z.any()).optional(),
    generatedSegments: z.array(segmentSchema).optional(),
    description: z.string().optional(),
    customAudio: customAudioSchema.optional(),
    audio: z
      .object({
        src: z.string().optional(),
      })
      .optional(),
  }),
  segments: z.array(segmentSchema),
  media: z.array(mediaAssetSchema).optional(),
  uniqueId: z.string().optional(),
  uniquId: z.string().optional(),
});

export type ManuscriptType = z.infer<typeof manuscriptSchema>;

export const processedManuscriptSchema = manuscriptSchema;
export type ProcessedManuscript = z.infer<typeof processedManuscriptSchema>;

export const customCutsSchema = z.object({
  portrait: z.string(),
  landscape: z.string(),
  duration: z.number(),
  offset: z.number(),
});

export const reporterVideoSchema = z.object({
  portrait: z.string(),
  landscape: z.string(),
  duration: z.number(),
  selected: z.boolean().optional(),
});

export const colorsSchema = z.object({
  text: z.object({
    text: z.string(),
    background: z.string(),
  }),
  progress: z.object({
    active: z.object({
      background: z.string(),
      text: z.string(),
    }),
    inactive: z.object({
      background: z.string(),
      text: z.string(),
    }),
  }),
  map: z.object({
    marker: z.string(),
  }),
  fotoCredits: z.object({
    text: z.string(),
    icon: z.string(),
  }),
});

export const broadcastFinishPresetIdEnum = z.enum([
  "documentary_sober",
  "archival_cinema",
  "breaking_direct",
  "explainer_clean",
]);

export type BroadcastFinishPresetId = z.infer<typeof broadcastFinishPresetIdEnum>;

export const broadcastFinishConfigSchema = z.object({
  presetId: broadcastFinishPresetIdEnum.default("documentary_sober"),
  showChapterRail: z.boolean().optional(),
  showTickerStrip: z.boolean().optional(),
  showSourceStamp: z.boolean().optional(),
  enableFilmGrain: z.boolean().optional(),
  enableMicroDrift: z.boolean().optional(),
  tickerHeadline: z.string().optional(),
});

export type BroadcastFinishConfig = z.infer<typeof broadcastFinishConfigSchema>;

export const playerSchema = z.object({
  stylePreset: editorialStylePresetIdEnum.optional(),
  editorialLayoutMode: editorialLayoutModeEnum.optional(),
  broadcastFinish: broadcastFinishConfigSchema.optional(),
  assetBaseUrl: z.string().optional(),
  logo: z.string().optional(),
  channelLogoUrl: z.string().optional(),
  logoStyle: z.string().optional(),
  defaultCameraMovements: z.array(cameraMovementsEnum).optional(),
  fonts: z.record(z.string(), z.string()).optional(),
  colors: colorsSchema.optional(),
  backgroundMusicVolume: z.number().optional(),
  backgroundMusic: z.string().optional(),
  intro: customCutsSchema.optional(),
  wipe: customCutsSchema.optional(),
  outro: customCutsSchema.optional(),
  reporterVideos: z
    .object({
      intro: z.record(z.string(), reporterVideoSchema).optional(),
      outro: z.record(z.string(), reporterVideoSchema).optional(),
    })
    .optional(),
});

export type PlayerConfig = z.infer<typeof playerSchema>;

export const appConfigSchema = z.object({
  name: z.string(),
  description: z.string(),
  id: z.string(),
  people: z.object({
    default: z.object({
      voice: z.string(),
      stability: z.number(),
      similarity_boost: z.number(),
      style: z.number(),
      use_speaker_boost: z.boolean(),
    }),
  }),
  manuscript: z.object({
    split_article_into_chapters: z.boolean(),
    intro: z.string().optional(),
    outro: z.string().optional(),
    script_prompt: z.string(),
    placement_prompt: z.string(),
    describe_images_prompt: z.string(),
  }),
  graphics: z.object({
    item_types: z.array(z.string()),
  }),
  audio: z.object({
    tts: z.string(),
    background: z.object({
      max_volume: z.number(),
      min_volume: z.number(),
      music: z.record(z.string(), z.any()).optional(),
    }),
    sync_silence: z.number(),
    segment_pause: z.number(),
    segment_pause_silence: z.number(),
  }),
  player: playerSchema.optional(),
  exportDefaults: z
    .object({
      exportType: z.string().optional(),
      logo: z.boolean().optional(),
      audio: z.boolean().optional(),
      voice: z.boolean().optional(),
      music: z.boolean().optional(),
    })
    .optional(),
  default_assets_base_url: z.string().optional(),
});

export type Config = z.infer<typeof appConfigSchema>;

export type FetcherField = {
  name: string;
  label: string;
  required: boolean;
  placeholder?: string;
};

export type FetcherOption = {
  id: string;
  title: string;
  description: string;
  fields: FetcherField[];
};

export type BrandOption = {
  id: string;
  brandName: string;
  scriptPrompt: string;
  placementPrompt?: string;
  describeImagesPrompt?: string;
  config?: Partial<Config>;
};

export const NEWS_CATEGORIES = [
  "france",
  "europe",
  "international",
  "economie",
  "technologie",
  "societe",
] as const;

export type NewsCategory = (typeof NEWS_CATEGORIES)[number];
export type LegacyNewsRegion = NewsCategory | "monde";

export function normalizeNewsCategory(raw?: string | null): NewsCategory {
  if (!raw) return "france";
  const normalized = raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
  if (normalized === "monde") return "international";
  if ((NEWS_CATEGORIES as readonly string[]).includes(normalized)) {
    return normalized as NewsCategory;
  }
  return "france";
}

export interface ClusterArticle {
  id?: string;
  title: string;
  link: string;
  source: string;
  sourceId?: string;
  sourceProvider?: "rss" | "worldnews" | "mediastack" | "freenewsapi";
  pubDate: string;
  eventDate?: string;
  category?: NewsCategory;
  accessStatus?: SourceAccessStatus;
  isPaywalled?: boolean;
  canonicalPublisher?: string;
  sourceTier?: SourceTier;
  isSyndicated?: boolean;
}

export interface EditionMetadata {
  isDailyEdition?: boolean;
  editionDate?: string;
  editionTitle?: string;
  editorialFormat?: EditorialFormatId;
  broadcastStyle?: EditionBroadcastStyle;
  editorialLayoutMode?: EditorialLayoutMode;
  storyCount?: number;
  selectedCategories?: NewsCategory[];
  worldRoundupKicker?: string;
  closingSynthesis?: string;
  createdAt?: string;
}

export interface ArticleSourceData {
  title: string;
  publisher?: string;
  author?: string;
  pubdate?: string;
  eventDate?: string;
  url?: string;
  image?: string;
  imageLicenseValidated?: false;
  content: string;
  importedAt: string;
  fetcherId: string;
  category?: NewsCategory;
  corroboratingSources?: ClusterArticle[];
  extractionMethod?:
    | "readability"
    | "json-ld"
    | "dom-paragraphs"
    | "meta-fallback"
    | "rss-fallback"
    | "worldnews-api"
    | "worldnews-extract"
    | "freenewsapi"
    | "manual";
  extractionWarning?: string;
  accessStatus?: SourceAccessStatus;
  isPaywalled?: boolean;
  paywallReason?: string;
  canonicalPublisher?: string;
  sourceTier?: SourceTier;
}

export type EditorialStatus =
  | "imported"
  | "script_generated"
  | "under_review"
  | "corrections_required"
  | "approved";

export interface EditorialRevision {
  timestamp: string;
  status: EditorialStatus;
  note?: string;
  author?: string;
  snapshotTexts?: string[];
}

export type DurationOption = "court" | "standard" | "long";

export interface WorldNewsQuotaStatus {
  configured: boolean;
  quotaUsed: number | null;
  quotaLeft: number | null;
  quotaRequest?: number | null;
  exhausted?: boolean;
  updatedAt: string | null;
}

export interface MediastackQuotaStatus {
  configured: boolean;
  month: string;
  requestsUsed: number;
  monthlyLimit: number;
  requestsRemaining: number;
  exhausted: boolean;
  delayedNotice: string;
  updatedAt: string | null;
}

export interface FreeNewsQuotaStatus {
  configured: boolean;
  dailyLimit: number;
  dailyUsed: number;
  dailyRemaining: number | null;
  dailyResetAt: string | null;
  monthlyLimit: number | null;
  monthlyRemaining: number | null;
  monthlyResetAt: string | null;
  exhausted: boolean;
  warning?: string | null;
  updatedAt: string | null;
}

export interface NewsGroupItem {
  id: string;
  title: string;
  link: string;
  source: string;
  sourceId: string;
  sourceProvider?: "rss" | "worldnews" | "mediastack" | "freenewsapi";
  pubDate: string;
  eventDate?: string;
  region: LegacyNewsRegion;
  category?: NewsCategory;
  broadcastCategory?: BroadcastNewsCategory;
  contentSnippet?: string;
  description?: string;
  text?: string;
  summary?: string;
  authors?: string[];
  publish_date?: string;
  source_country?: string;
  image?: string;
  licenseValidated?: false;
  relatedSources: string[];
  sourceCount: number;
  clusterArticles?: ClusterArticle[];
  accessStatus?: SourceAccessStatus;
  isPaywalled?: boolean;
  canonicalPublisher?: string;
  sourceTier?: SourceTier;
  independentSourceCount?: number;
  independenceScore?: number;
  hasOfficialSource?: boolean;
  wireEchoCount?: number;
  claimsRequiringVerification?: string[];
}

export interface RankedNewsItem extends NewsGroupItem {
  score: number;
  category: NewsCategory;
  reason: string;
  isAiRanked: boolean;
}

export type ApprovalProductionContext = {
  voiceSettings?: {
    defaultVoice?: string;
    stability?: number;
    similarityBoost?: number;
    style?: number;
    useSpeakerBoost?: boolean;
    ttsEngine?: string;
  };
  stylePreset?: EditorialStylePresetId;
  captionsSettings?: {
    textColors?: { text?: string; background?: string };
    fonts?: Record<string, string>;
    showCaptions?: boolean;
  };
  renderSettings?: {
    logo?: string;
    channelLogoUrl?: string;
    logoStyle?: string;
    showLogo?: boolean;
    backgroundMusic?: string;
    backgroundMusicVolume?: number;
    intro?: { portrait?: string; landscape?: string; duration?: number; offset?: number };
    outro?: { portrait?: string; landscape?: string; duration?: number; offset?: number };
    wipe?: { portrait?: string; landscape?: string; duration?: number; offset?: number };
    reporterVideos?: {
      intro?: Record<string, { portrait: string; landscape: string; duration: number; selected?: boolean }>;
      outro?: Record<string, { portrait: string; landscape: string; duration: number; selected?: boolean }>;
    };
    audioMix?: {
      syncSilence?: number;
      segmentPause?: number;
      segmentPauseSilence?: number;
      maxVolume?: number;
      minVolume?: number;
    };
  };
};

export type EditorialApprovalRecord = {
  approvedAt: string;
  approvedBy: string;
  note?: string;
  approvalFingerprint: string;
  mediaRightsFingerprint?: string;
  aiReviewFingerprint?: string;
  productionContext?: ApprovalProductionContext;
};

export const claimResolutionStatusEnum = z.enum([
  "unresolved",
  "verified",
  "rejected",
  "opinion_attributed",
]);
export type ClaimResolutionStatus = z.infer<typeof claimResolutionStatusEnum>;

export interface ClaimEditorialResolution {
  status: ClaimResolutionStatus;
  materialToCentralClaim: boolean;
  contradictsVerifiedSource: boolean;
  reason?: string;
  sourceRef?: string;
  resolvedBy?: string;
  resolvedAt?: string;
}

export interface DossierClaimEntry {
  id: string;
  claimText: string;
  speaker?: string;
  timecode?: string;
  resolution: ClaimEditorialResolution;
}

export interface DirectQuoteEntry {
  id?: string;
  quote: string;
  speaker: string;
  sourceTitle?: string;
  timecode?: string;
}

export interface TranscriptDossier {
  videoId: string;
  title?: string;
  channelTitle: string;
  watchUrl: string;
  publishedAt?: string;
  language?: string;
  sourceKind?: "srt" | "whisper" | "manual";
  fullText: string;
  reviewed: boolean;
  reviewedAt?: string;
  reviewedBy?: string;
  claims: DossierClaimEntry[];
  claimsRequiringVerification: string[];
  directQuotes: Array<DirectQuoteEntry | string>;
  opinions: Array<{ text: string; speaker?: string } | string>;
  createdAt?: string;
  updatedAt?: string;
}

export interface ExternalResearchSource {
  id?: string;
  sourceKind: "rss" | "article" | "official" | "youtube";
  title: string;
  url?: string;
  publisher?: string;
  publishedAt?: string;
  excerpt?: string;
  content?: string;
  facts?: PersistedExtractedFact[];
  verified?: boolean;
}

export interface StoryResearchState {
  dossierReviewed?: boolean;
  externalSourcesFingerprint?: string;
  dossierFingerprint?: string;
  combinedFingerprint?: string;
  lastUpdatedAt?: string;
  notes?: string;
}

export interface ScriptProvenance {
  fingerprintAlgorithm: "fnv1a64";
  externalSourcesFingerprint: string;
  dossierFingerprint: string;
  combinedFingerprint: string;
  generatedAt: string;
  generatorMode?: "ollama" | "deterministic";
  fallbackUsed?: boolean;
  fallbackReason?: string;
  sourceCount?: number;
  verifiedClaimIds?: string[];
  rejectedClaimIds?: string[];
  sourceFactIds?: string[];
  traceabilityCoverage?: number;
  quotedCount?: number;
  attributionNotes?: string[];
}

export interface EditorialNote {
  id: string;
  kind:
    | "sensitivity"
    | "contradiction"
    | "partial_source"
    | "rejected_claim"
    | "opinion_attribution";
  severity: "info" | "warning";
  message: string;
  sourceRef?: string;
  createdAt?: string;
}

export type Tab = {
  storyId?: string;
  articleUrl: string;
  manuscript: ManuscriptType;
  projectId?: string;
  backendGenerationId?: string;
  originalArticle?: ArticleSourceData;
  sourceMetadata?: TabSourceMetadata;
  customAudio?: CustomAudioType;
  editorialStatus?: EditorialStatus;
  revisions?: EditorialRevision[];
  originalScriptSnapshot?: string[];
  approvedScriptSnapshot?: string[];
  approvedFingerprint?: string;
  approvedAt?: string;
  approval?: EditorialApprovalRecord;
  durationOption?: DurationOption;
  isSensitive?: boolean;
  includeSpokenDisclaimer?: boolean;
  editorialNotes?: EditorialNote[];
  sources?: Array<{ name: string; url?: string }>;
  category?: NewsCategory;
  broadcastCategory?: BroadcastNewsCategory;
  eventDate?: string;
  clusterArticles?: ClusterArticle[];
  storyOrder?: number;
  editorialBeats?: EditorialBeats;
  extractionWarning?: string;
  voice?: string;
  accessStatus?: SourceAccessStatus;
  scriptQuality?: ScriptQualityCheck;
  editorialIntelligence?: EditorialIntelligenceBundle;
  visualPlan?: StoryVisualPlan;
  editionMediaWarnings?: EditionMediaDeduplicationWarning[];
  storyFormatMode?: HybridEditorialFormatMode;
  appliedStoryFormat?: ResolvedStoryFormat;
  broadcastStyle?: EditionBroadcastStyle;
  youtubeDossier?: TranscriptDossier;
  researchState?: StoryResearchState;
  scriptProvenance?: ScriptProvenance;
  externalSources?: ExternalResearchSource[];
  verifiedHistoricalDateWarnings?: Array<{
    warning: string;
    acknowledgedAt: string;
    acknowledgedBy: string;
  }>;
};

export interface GdeltContextPoint {
  date: string;
  label: string;
  value: number;
}

export interface GdeltCoverageContext {
  success: boolean;
  degraded?: boolean;
  query: string;
  timespan: "24h" | "7d" | "30d";
  mode: "timelinevol" | "timelinetone";
  windowLabel: string;
  subtitle: string;
  sourceLabel: string;
  unit: string;
  fetchedAt: string;
  isCached: boolean;
  points: GdeltContextPoint[];
  summary?: {
    latestValue: number;
    peakValue: number;
    peakLabel: string;
    averageValue: number;
  };
  error?: string;
}

export type ProjectOption = {
  id: string;
  name: string;
  isUserSaved?: boolean;
  isDailyEdition?: boolean;
  storyCount?: number;
  editionDate?: string;
  createdAt?: string;
  updatedAt?: string;
  broadcastStyle?: EditionBroadcastStyle;
  leadHeadline?: string;
};

export type SavedProject = ProjectOption;

