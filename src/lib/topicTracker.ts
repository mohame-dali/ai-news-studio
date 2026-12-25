import {
  idbDeleteTrackerItem,
  idbGetAllTrackerItems,
  idbSaveAllTrackerItems,
  idbSaveTrackerItem,
} from "./indexedDbStorage";

export type TrackerFormat = "9:16" | "16:9";

export type TrackerStylePreset =
  | "e24-modern"
  | "vox_classic"
  | "vox_modern"
  | (string & {});

export type TrackerStatus =
  | "a_faire"
  | "script_pret"
  | "video_prete"
  | "publie_tiktok";

export interface TrackerItem {
  id: string;
  title: string;
  editionId?: string;
  format: TrackerFormat;
  stylePreset: TrackerStylePreset;
  status: TrackerStatus;
  plannedDate?: string;
  publishedAt?: string;
  tiktokUrl?: string;
  notes: string;
  updatedAt: string;
}

export interface TrackerCounts {
  total: number;
  a_faire: number;
  script_pret: number;
  video_prete: number;
  publie_tiktok: number;
}

export interface TrackerEditionSeed {
  id: string;
  title: string;
  format?: TrackerFormat;
  stylePreset?: TrackerStylePreset;
  hasScript?: boolean;
  updatedAt?: string;
}

export const STORAGE_KEY_TRACKER = "videofy_topic_tracker_v1";

export const TRACKER_STATUS_LABELS: Record<TrackerStatus, string> = {
  a_faire: "À faire",
  script_pret: "Script prêt",
  video_prete: "Vidéo prête",
  publie_tiktok: "Publié sur TikTok",
};

export const TRACKER_STATUS_ORDER: TrackerStatus[] = [
  "a_faire",
  "script_pret",
  "video_prete",
  "publie_tiktok",
];

export const TRACKER_STYLE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "e24-modern", label: "e24-modern" },
  { value: "vox_classic", label: "vox_classic" },
  { value: "vox_modern", label: "vox_modern" },
];

export const TRACKER_FORMAT_OPTIONS: Array<{ value: TrackerFormat; label: string }> = [
  { value: "9:16", label: "9:16 (TikTok / Vertical)" },
  { value: "16:9", label: "16:9 (Horizontal)" },
];

let memoryTrackerCache: TrackerItem[] | null = null;
let localTrackerIdCounter = 0;

function generateTrackerId(): string {
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.randomUUID === "function"
  ) {
    return `trk-${globalThis.crypto.randomUUID()}`;
  }
  localTrackerIdCounter += 1;
  return `trk-${Date.now().toString(36)}-${localTrackerIdCounter.toString(36)}`;
}

export function isValidTrackerStatus(value: unknown): value is TrackerStatus {
  return (
    value === "a_faire" ||
    value === "script_pret" ||
    value === "video_prete" ||
    value === "publie_tiktok"
  );
}

export function isValidTrackerFormat(value: unknown): value is TrackerFormat {
  return value === "9:16" || value === "16:9";
}

/**
 * Strictly accepts only http:// or https:// URLs with a valid hostname.
 * Rejects javascript:, data:, vbscript:, file:, and malformed URLs.
 */
export function validateTiktokUrl(
  raw?: string | null
): { ok: true; value?: string } | { ok: false; error: string } {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    return { ok: true, value: undefined };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: "URL TikTok invalide : saisissez un lien complet commençant par https://.",
    };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      ok: false,
      error: "Protocole interdit : seuls les liens https:// et http:// sont autorisés.",
    };
  }
  if (!parsed.hostname || parsed.hostname.length < 3) {
    return {
      ok: false,
      error: "URL TikTok incomplète : nom de domaine manquant.",
    };
  }
  return { ok: true, value: parsed.toString() };
}

export function normalizeIsoDateOnly(raw?: string | null): string | undefined {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toISOString().slice(0, 10);
}

export function normalizeTrackerItemInput(
  input: Partial<TrackerItem> & { title: string }
): TrackerItem {
  const title = (input.title || "").trim();
  if (!title) {
    throw new Error("Le titre du sujet est obligatoire.");
  }
  const urlCheck = validateTiktokUrl(input.tiktokUrl);
  if (!urlCheck.ok) {
    throw new Error(urlCheck.error);
  }
  const status: TrackerStatus = isValidTrackerStatus(input.status)
    ? input.status
    : "a_faire";
  const format: TrackerFormat = isValidTrackerFormat(input.format)
    ? input.format
    : "9:16";
  const stylePreset =
    typeof input.stylePreset === "string" && input.stylePreset.trim()
      ? input.stylePreset.trim()
      : "e24-modern";
  const editionId =
    typeof input.editionId === "string" && input.editionId.trim()
      ? input.editionId.trim()
      : undefined;
  const plannedDate = normalizeIsoDateOnly(input.plannedDate);
  let publishedAt = normalizeIsoDateOnly(input.publishedAt);
  if (status === "publie_tiktok" && !publishedAt) {
    publishedAt = new Date().toISOString().slice(0, 10);
  }

  return {
    id:
      typeof input.id === "string" && input.id.trim()
        ? input.id.trim()
        : generateTrackerId(),
    title,
    ...(editionId ? { editionId } : {}),
    format,
    stylePreset,
    status,
    ...(plannedDate ? { plannedDate } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    ...(urlCheck.value ? { tiktokUrl: urlCheck.value } : {}),
    notes: typeof input.notes === "string" ? input.notes.trim() : "",
    updatedAt:
      typeof input.updatedAt === "string" && input.updatedAt.trim()
        ? input.updatedAt
        : new Date().toISOString(),
  };
}

function sortTrackerItems(items: TrackerItem[]): TrackerItem[] {
  return [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function readLocalStorageItems(): TrackerItem[] {
  if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
    return [];
  }
  try {
    const raw = globalThis.localStorage.getItem(STORAGE_KEY_TRACKER);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const valid: TrackerItem[] = [];
    for (const candidate of parsed) {
      if (!candidate || typeof candidate !== "object") continue;
      const obj = candidate as Partial<TrackerItem>;
      if (typeof obj.title !== "string" || !obj.title.trim()) continue;
      try {
        valid.push(normalizeTrackerItemInput({ ...obj, title: obj.title }));
      } catch {
        // Drop entries with invalid/unsafe URLs on load
        try {
          valid.push(
            normalizeTrackerItemInput({ ...obj, title: obj.title, tiktokUrl: undefined })
          );
        } catch {
          // ignore malformed entry
        }
      }
    }
    return sortTrackerItems(valid);
  } catch {
    return [];
  }
}

function writeLocalStorageItems(items: TrackerItem[]): void {
  if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
    return;
  }
  try {
    globalThis.localStorage.setItem(STORAGE_KEY_TRACKER, JSON.stringify(items));
  } catch {
    // Quota or disabled localStorage — IndexedDB & memory mirror still retain state
  }
}

export function loadTrackerItems(): TrackerItem[] {
  if (memoryTrackerCache === null) {
    memoryTrackerCache = readLocalStorageItems();
  }
  return [...memoryTrackerCache];
}

export async function hydrateTrackerFromIndexedDb(): Promise<TrackerItem[]> {
  const fromLocal = loadTrackerItems();
  const fromDb = await idbGetAllTrackerItems();
  if (fromDb.length === 0 && fromLocal.length === 0) {
    return [];
  }
  const merged = new Map<string, TrackerItem>();
  for (const item of fromLocal) {
    merged.set(item.id, item);
  }
  for (const rawItem of fromDb) {
    if (!rawItem || typeof rawItem.id !== "string" || typeof rawItem.title !== "string") {
      continue;
    }
    let normalized: TrackerItem;
    try {
      normalized = normalizeTrackerItemInput(rawItem);
    } catch {
      try {
        normalized = normalizeTrackerItemInput({ ...rawItem, tiktokUrl: undefined });
      } catch {
        continue;
      }
    }
    const existing = merged.get(normalized.id);
    if (!existing || normalized.updatedAt.localeCompare(existing.updatedAt) >= 0) {
      merged.set(normalized.id, normalized);
    }
  }
  const sorted = sortTrackerItems(Array.from(merged.values()));
  memoryTrackerCache = sorted;
  writeLocalStorageItems(sorted);
  if (fromDb.length < sorted.length) {
    await idbSaveAllTrackerItems(sorted);
  }
  return [...sorted];
}

export function saveTrackerItem(
  input: Partial<TrackerItem> & { title: string }
): TrackerItem {
  const normalized = normalizeTrackerItemInput({
    ...input,
    updatedAt: new Date().toISOString(),
  });
  const current = loadTrackerItems();
  const next = sortTrackerItems([
    normalized,
    ...current.filter((item) => item.id !== normalized.id),
  ]);
  memoryTrackerCache = next;
  writeLocalStorageItems(next);
  void idbSaveTrackerItem(normalized);
  return normalized;
}

export function updateTrackerItemStatus(
  id: string,
  status: TrackerStatus
): TrackerItem | null {
  const current = loadTrackerItems();
  const existing = current.find((item) => item.id === id);
  if (!existing) return null;
  const updated = normalizeTrackerItemInput({
    ...existing,
    status,
    publishedAt:
      status === "publie_tiktok"
        ? existing.publishedAt || new Date().toISOString().slice(0, 10)
        : existing.publishedAt,
    updatedAt: new Date().toISOString(),
  });
  const next = sortTrackerItems(
    current.map((item) => (item.id === id ? updated : item))
  );
  memoryTrackerCache = next;
  writeLocalStorageItems(next);
  void idbSaveTrackerItem(updated);
  return updated;
}

export function deleteTrackerItem(id: string): boolean {
  const current = loadTrackerItems();
  const next = current.filter((item) => item.id !== id);
  if (next.length === current.length) return false;
  memoryTrackerCache = next;
  writeLocalStorageItems(next);
  void idbDeleteTrackerItem(id);
  return true;
}

export function replaceAllTrackerItems(items: TrackerItem[]): TrackerItem[] {
  const deduped = new Map<string, TrackerItem>();
  for (const item of items) {
    const normalized = normalizeTrackerItemInput(item);
    deduped.set(normalized.id, normalized);
  }
  const sorted = sortTrackerItems(Array.from(deduped.values()));
  memoryTrackerCache = sorted;
  writeLocalStorageItems(sorted);
  void idbSaveAllTrackerItems(sorted);
  return [...sorted];
}

export function resetTrackerCacheForTesting(): void {
  memoryTrackerCache = null;
}

export function computeTrackerCounts(items: TrackerItem[]): TrackerCounts {
  const counts: TrackerCounts = {
    total: items.length,
    a_faire: 0,
    script_pret: 0,
    video_prete: 0,
    publie_tiktok: 0,
  };
  for (const item of items) {
    counts[item.status] += 1;
  }
  return counts;
}

/**
 * Auto-imports saved editions without duplicating entries already linked via editionId.
 */
export function syncTrackerWithSavedEditions(
  existingItems: TrackerItem[],
  editions: TrackerEditionSeed[]
): { items: TrackerItem[]; addedCount: number } {
  const knownEditionIds = new Set(
    existingItems
      .map((item) => item.editionId?.trim())
      .filter((id): id is string => Boolean(id))
  );
  const added: TrackerItem[] = [];
  for (const edition of editions) {
    const cleanId = edition.id?.trim();
    const cleanTitle = edition.title?.trim();
    if (!cleanId || !cleanTitle || knownEditionIds.has(cleanId)) {
      continue;
    }
    knownEditionIds.add(cleanId);
    added.push(
      normalizeTrackerItemInput({
        title: cleanTitle,
        editionId: cleanId,
        format: edition.format ?? "9:16",
        stylePreset: edition.stylePreset || "e24-modern",
        status: edition.hasScript ? "script_pret" : "a_faire",
        notes: "",
        updatedAt: edition.updatedAt || new Date().toISOString(),
      })
    );
  }
  if (added.length === 0) {
    return { items: [...existingItems], addedCount: 0 };
  }
  const next = sortTrackerItems([...added, ...existingItems]);
  memoryTrackerCache = next;
  writeLocalStorageItems(next);
  void idbSaveAllTrackerItems(next);
  return { items: [...next], addedCount: added.length };
}

/**
 * Neutralizes spreadsheet formula injection prefixes (=, +, -, @, tab, CR)
 * and applies RFC 4180 CSV quoting.
 */
export function neutralizeCsvCell(raw: unknown): string {
  const text = raw === null || raw === undefined ? "" : String(raw);
  const needsPrefix = /^[=+\-@\t\r]/.test(text);
  const safe = needsPrefix ? `'${text}` : text;
  if (/[",\r\n;]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function exportTrackerItemsToCsv(items: TrackerItem[]): string {
  const headers = [
    "ID",
    "Titre",
    "ID Édition",
    "Format",
    "Style",
    "Statut",
    "Date prévue",
    "Date de publication",
    "Lien TikTok",
    "Notes",
    "Mis à jour",
  ];
  const lines = [headers.map(neutralizeCsvCell).join(",")];
  for (const item of items) {
    lines.push(
      [
        item.id,
        item.title,
        item.editionId ?? "",
        item.format,
        item.stylePreset,
        TRACKER_STATUS_LABELS[item.status],
        item.plannedDate ?? "",
        item.publishedAt ?? "",
        item.tiktokUrl ?? "",
        item.notes,
        item.updatedAt,
      ]
        .map(neutralizeCsvCell)
        .join(",")
    );
  }
  return lines.join("\r\n");
}

export interface TrackerBackupEnvelope {
  schemaVersion: 1;
  app: "ai-news-studio";
  kind: "topic-tracker";
  exportedAt: string;
  items: TrackerItem[];
}

export function serializeTrackerBackupJson(items: TrackerItem[]): string {
  const envelope: TrackerBackupEnvelope = {
    schemaVersion: 1,
    app: "ai-news-studio",
    kind: "topic-tracker",
    exportedAt: new Date().toISOString(),
    items,
  };
  return JSON.stringify(envelope, null, 2);
}

export function parseTrackerBackupJson(rawJson: string): TrackerItem[] {
  const parsed = JSON.parse(rawJson) as unknown;
  let candidates: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    candidates = parsed;
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as { items?: unknown; trackerItems?: unknown };
    if (Array.isArray(obj.items)) {
      candidates = obj.items;
    } else if (Array.isArray(obj.trackerItems)) {
      candidates = obj.trackerItems;
    }
  }
  if (!candidates) {
    throw new Error(
      "Format JSON de suivi invalide : tableau d’entrées ou { items: [...] } attendu."
    );
  }
  const deduped = new Map<string, TrackerItem>();
  for (const rawItem of candidates) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const obj = rawItem as Partial<TrackerItem>;
    if (typeof obj.title !== "string" || !obj.title.trim()) continue;
    const normalized = normalizeTrackerItemInput({ ...obj, title: obj.title });
    deduped.set(normalized.id, normalized);
  }
  return sortTrackerItems(Array.from(deduped.values()));
}
