import type { ExtractedFact } from "@/services/ollamaClient";
import type { ProcessedManuscript, Tab } from "@/types";

export function resolveTikTokMetadataFacts(
  tabs: Tab[],
  processedManuscripts: ProcessedManuscript[]
): ExtractedFact[] {
  const persistedFacts: ExtractedFact[] = (tabs || [])
    .flatMap((tab) => tab?.sourceMetadata?.facts || [])
    .filter((item) => Boolean(item?.fact && item.fact.trim().length >= 5))
    .map((item) => ({
      fact: item.fact.trim(),
      ...((item.when || item.date) ? { when: item.when || item.date } : {}),
      ...(item.who ? { who: item.who } : {}),
      ...(item.where ? { where: item.where } : {}),
      ...((item.number || item.numbers?.[0])
        ? { number: item.number || item.numbers?.[0] }
        : {}),
    }));

  if (persistedFacts.length > 0) {
    return persistedFacts;
  }

  // Legacy fallback when older saved projects predate persisted sourceMetadata.facts
  return (processedManuscripts || []).flatMap((manuscript) =>
    (manuscript.segments || [])
      .map((segment) => segment.text || segment.texts?.[0]?.displayText || "")
      .filter((fact) => fact.trim().length >= 5)
      .map((fact) => ({ fact: fact.trim() }))
  );
}
