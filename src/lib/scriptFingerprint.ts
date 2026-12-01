import { MediaAssetType, Tab, normalizeNewsCategory } from "@/types";

export interface TabApprovalValidationResult {
  valid: boolean;
  reason?: "not_approved" | "missing_snapshot" | "script_changed" | "metadata_changed";
}

/**
 * Resolve a stable, position-independent story identifier for a Tab.
 */
export function getTabStoryId(tab: Tab | undefined | null, fallbackIndex = 0): string {
  if (!tab) return `tab-${fallbackIndex}`;
  const legacyMeta = tab.manuscript?.meta as { uniqueId?: string; uniquId?: string } | undefined;
  const legacyTab = tab as { uniqueId?: string; uniquId?: string };
  return (
    tab.storyId ||
    legacyMeta?.uniqueId ||
    legacyMeta?.uniquId ||
    legacyTab?.uniqueId ||
    legacyTab?.uniquId ||
    tab.projectId ||
    tab.articleUrl ||
    `tab-${fallbackIndex}`
  );
}

/**
 * Ensure every tab in an array has a distinct stable storyId without altering
 * already-unique identifiers (preserving backward compatibility).
 */
export function ensureUniqueTabStoryIds(tabs: Tab[]): Tab[] {
  const seen = new Set<string>();
  return tabs.map((tab, idx) => {
    let candidate = getTabStoryId(tab, idx);
    if (seen.has(candidate)) {
      candidate = `${candidate}-${idx}`;
      let suffix = 1;
      while (seen.has(candidate)) {
        candidate = `${getTabStoryId(tab, idx)}-${idx}-${suffix++}`;
      }
      return {
        ...tab,
        storyId: candidate,
      };
    }
    seen.add(candidate);
    if (tab.storyId === candidate) {
      return tab;
    }
    return {
      ...tab,
      storyId: candidate,
    };
  });
}

/**
 * Canonical fingerprint of a single story's script content.
 * Intentionally excludes array position (`tabIndex`) and `storyOrder`
 * so reordering stories in an edition never invalidates unchanged stories.
 */
export function computeTabScriptFingerprint(tab: Tab): string {
  const segments = tab?.manuscript?.segments || [];
  return JSON.stringify({
    title: (tab?.manuscript?.meta?.title || "").trim(),
    segments: segments.map((seg, segIndex) => ({
      id: String(seg.id ?? segIndex),
      text: seg.text || "",
      texts: (seg.texts || []).map((t) => ({
        text: t.text || "",
        displayText: t.displayText || "",
      })),
    })),
  });
}

/**
 * Canonical fingerprint of relevant source & editorial metadata for a single story.
 * Intentionally excludes `storyOrder` and array index.
 */
export function computeTabMetadataFingerprint(tab: Tab): string {
  const rawSources = tab?.sources || tab?.manuscript?.meta?.sources || [];
  const orig = tab?.originalArticle;

  return JSON.stringify({
    articleUrl: tab?.manuscript?.meta?.articleUrl || tab?.articleUrl || "",
    byline: tab?.manuscript?.meta?.byline || "",
    pubdate: tab?.manuscript?.meta?.pubdate || "",
    isSensitive: Boolean(tab?.isSensitive ?? tab?.manuscript?.meta?.isSensitive),
    category: tab?.category ? normalizeNewsCategory(tab.category) : "",
    eventDate: tab?.eventDate || orig?.eventDate || "",
    sources: rawSources.map((s) => ({
      name: s.name || "",
      url: s.url || "",
    })),
    originalArticle: orig
      ? {
          title: orig.title || "",
          publisher: orig.publisher || "",
          author: orig.author || "",
          pubdate: orig.pubdate || "",
          eventDate: orig.eventDate || "",
          url: orig.url || "",
          content: orig.content || "",
          category: orig.category ? normalizeNewsCategory(orig.category) : "",
        }
      : null,
  });
}

/**
 * Combined canonical fingerprint stored on a Tab at the moment of approval.
 */
export function computeTabApprovalFingerprint(tab: Tab): string {
  return JSON.stringify({
    v: 2,
    script: computeTabScriptFingerprint(tab),
    meta: computeTabMetadataFingerprint(tab),
  });
}

/**
 * Validate whether a single Tab's editorial approval is still intact.
 * Supports both Phase 2 (`approvedFingerprint`) and legacy Phase 1 (`approvedScriptSnapshot`) records.
 */
export function isTabApprovalValid(tab: Tab | undefined | null): TabApprovalValidationResult {
  if (!tab || tab.editorialStatus !== "approved") {
    return { valid: false, reason: "not_approved" };
  }

  if (tab.approvedFingerprint) {
    try {
      const parsed = JSON.parse(tab.approvedFingerprint) as {
        v?: number;
        script?: string;
        meta?: string;
      };
      if (parsed && parsed.v === 2 && typeof parsed.script === "string" && typeof parsed.meta === "string") {
        if (computeTabScriptFingerprint(tab) !== parsed.script) {
          return { valid: false, reason: "script_changed" };
        }
        if (computeTabMetadataFingerprint(tab) !== parsed.meta) {
          return { valid: false, reason: "metadata_changed" };
        }
        return { valid: true };
      }
    } catch {
      // Fallback to direct string comparison if not structured JSON
    }
    return tab.approvedFingerprint === computeTabApprovalFingerprint(tab)
      ? { valid: true }
      : { valid: false, reason: "script_changed" };
  }

  // Backward-compatible legacy check for pre-Phase-2 approved records
  const snapshot = tab.approvedScriptSnapshot;
  if (!snapshot || snapshot.length === 0) {
    return { valid: false, reason: "missing_snapshot" };
  }

  const currentTexts = (tab.manuscript?.segments || []).map((s) => s.text || "");
  if (currentTexts.length !== snapshot.length) {
    return { valid: false, reason: "script_changed" };
  }

  for (let i = 0; i < currentTexts.length; i++) {
    if (currentTexts[i] !== snapshot[i]) {
      return { valid: false, reason: "script_changed" };
    }
  }

  return { valid: true };
}

/**
 * Create a snapshot of script segment texts (used for single-tab or edition snapshots).
 */
export function createScriptSnapshot(tabs: Tab[]): string[] {
  const snapshot: string[] = [];

  (tabs || []).forEach((tab) => {
    const segments = tab?.manuscript?.segments || [];
    segments.forEach((seg) => {
      snapshot.push(seg.text || "");
    });
  });

  return snapshot;
}

/**
 * Legacy helper kept for compatibility — matches `createScriptSnapshot(tabs).join("|||")`.
 */
export function generateScriptFingerprint(tabs: Tab[]): string {
  if (!tabs || tabs.length === 0) {
    return "empty";
  }
  return createScriptSnapshot(tabs).join("|||");
}

/**
 * Compare current script segment texts with a stored snapshot.
 */
export function isScriptUnchanged(tabs: Tab[], approvedSnapshot: string[]): boolean {
  if (!approvedSnapshot || approvedSnapshot.length === 0) {
    return false;
  }

  const currentTexts = createScriptSnapshot(tabs);
  if (currentTexts.length !== approvedSnapshot.length) {
    return false;
  }
  return currentTexts.every((text, idx) => text === approvedSnapshot[idx]);
}

/**
 * Synchronous deterministic 64-bit FNV-1a dual-lane hash encoded as 16-char hex.
 * Used in synchronous UI handlers and rights-audit validation without async WebCrypto or Node crypto.
 */
export function computeDeterministicHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (c + i) & 0xff;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${part1}${part2}`;
}

/**
 * Resolve a stable per-asset identifier for binding media rights certification.
 */
export function getMediaAssetId(media: MediaAssetType | undefined | null): string {
  if (!media) return "";
  if (media.type === "image") {
    return media.imageAsset?.id || media.url || "";
  }
  if (media.type === "video") {
    return media.videoAsset?.id || media.url || "";
  }
  if (media.type === "map") {
    return `map:${media.location.lat.toFixed(4)},${media.location.lon.toFixed(4)}`;
  }
  return "";
}

/**
 * Compute a deterministic synchronous audit hash strictly bound to the active media asset's identity and license fields.
 */
export function computeMediaRightsHash(media: MediaAssetType | undefined | null): string {
  if (!media) return "";
  const url = "url" in media && typeof media.url === "string" ? media.url.trim() : "";
  const payload = JSON.stringify({
    id: getMediaAssetId(media),
    type: media.type,
    url,
    source: (media.source || "").trim(),
    license: (media.license || "").trim(),
    licenseUrl: (media.licenseUrl || "").trim(),
    author: (media.author || "").trim(),
    byline: (media.byline || "").trim(),
  });
  return computeDeterministicHash(payload);
}

