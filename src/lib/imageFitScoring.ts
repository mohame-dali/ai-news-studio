import type { ImageFitCheck, MediaFitScore } from "../types/index.ts";
import {
  type MediaFitCandidateInput,
  type MediaFitContext,
  detectNamedPersonLikenessRisk,
  evaluateImageFit,
  evaluateImageFitAndRisk,
  rankAndFilterMediaCandidates,
  scoreMediaCandidateFit,
  stripNegatedEditorialClauses,
} from "./mediaFit.ts";

export type { ImageFitCheck, MediaFitCandidateInput, MediaFitContext, MediaFitScore };

export {
  detectNamedPersonLikenessRisk,
  evaluateImageFit,
  evaluateImageFitAndRisk,
  rankAndFilterMediaCandidates,
  scoreMediaCandidateFit,
  stripNegatedEditorialClauses,
};
