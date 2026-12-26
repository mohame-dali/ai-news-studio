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
  /** Optional repeatable rubric, e.g. « Le chiffre du jour ». */
  seriesName?: string;
  /** Optional episode number within the series (1-based). */
  episodeNumber?: number;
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

/** Repeatable editorial rubrics. `seriesName` stays free-form in the
 *  model — these are the suggested values offered by the UI. */
export const TRACKER_SERIES_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "Le chiffre du jour", label: "Le chiffre du jour" },
  { value: "Vrai ou faux ?", label: "Vrai ou faux ?" },
  { value: "En 60 secondes", label: "En 60 secondes" },
];

/**
 * Cross-tab invalidation + deletion tombstones.
 *
 * Two open tabs share localStorage, so tombstones live there (same store
 * as the tracker mirror) and are also broadcast: a `BroadcastChannel`
 * message for tabs that support it, plus a `storage` event (fired in
 * other tabs whenever localStorage changes). Mutations call
 * `notifyTrackerChanged()`; `subscribeTrackerChanges()` coalesces
 * notifications (250 ms) so a hydrate round-trip cannot ping-pong.
 * Tombstones are pruned after 90 days and capped at 500 entries.
 */
export const STORAGE_KEY_TRACKER_TOMBSTONES =
  "videofy_topic_tracker_tombstones_v1";
const STORAGE_KEY_TRACKER_SYNC = "videofy_topic_tracker_sync_v1";
const TRACKER_SYNC_CHANNEL = "videofy_topic_tracker_sync";
const MAX_TRACKER_TOMBSTONES = 500;
const TRACKER_TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export interface TrackerTombstone {
  id: string;
  deletedAt: string;
}

let trackerBroadcastChannel: BroadcastChannel | null = null;

function getTrackerBroadcastChannel(): BroadcastChannel | null {
  if (
    typeof globalThis === "undefined" ||
    typeof (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel !==
      "function"
  ) {
    return null;
  }
  if (!trackerBroadcastChannel) {
    try {
      trackerBroadcastChannel = new (
        globalThis as { BroadcastChannel: typeof BroadcastChannel }
      ).BroadcastChannel(TRACKER_SYNC_CHANNEL);
    } catch {
      return null;
    }
  }
  return trackerBroadcastChannel;
}

export function notifyTrackerChanged(): void {
  const at = new Date().toISOString();
  try {
    getTrackerBroadcastChannel()?.postMessage({ type: "tracker-changed", at });
  } catch {
    // BroadcastChannel unavailable — the storage event below still notifies.
  }
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      globalThis.localStorage.setItem(STORAGE_KEY_TRACKER_SYNC, at);
    }
  } catch {
    // Storage unavailable — in-memory state is unaffected.
  }
}

/** Subscribe to tracker changes made in other tabs. Returns an unsubscribe. */
export function subscribeTrackerChanges(onChange: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      onChange();
    }, 250);
  };
  const channel = getTrackerBroadcastChannel();
  const onMessage = (event: MessageEvent) => {
    const type = (event?.data as { type?: unknown } | null)?.type;
    if (type === "tracker-changed" || type === "tracker-deleted") schedule();
  };
  channel?.addEventListener("message", onMessage);
  const onStorage = (event: StorageEvent) => {
    if (
      event.key === STORAGE_KEY_TRACKER ||
      event.key === STORAGE_KEY_TRACKER_TOMBSTONES ||
      event.key === STORAGE_KEY_TRACKER_SYNC
    ) {
      schedule();
    }
  };
  if (
    typeof globalThis !== "undefined" &&
    typeof (globalThis as { addEventListener?: unknown }).addEventListener ===
      "function"
  ) {
    (globalThis as unknown as Window).addEventListener("storage", onStorage);
  }
  return () => {
    if (timer) clearTimeout(timer);
    channel?.removeEventListener("message", onMessage);
    if (
      typeof globalThis !== "undefined" &&
      typeof (globalThis as { removeEventListener?: unknown })
        .removeEventListener === "function"
    ) {
      (globalThis as unknown as Window).removeEventListener(
        "storage",
        onStorage
      );
    }
  };
}

export function loadTrackerTombstones(): TrackerTombstone[] {
  if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
    return [];
  }
  try {
    const raw = globalThis.localStorage.getItem(STORAGE_KEY_TRACKER_TOMBSTONES);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cutoff = Date.now() - TRACKER_TOMBSTONE_TTL_MS;
    const valid: TrackerTombstone[] = [];
    for (const candidate of parsed) {
      if (!candidate || typeof candidate !== "object") continue;
      const obj = candidate as Partial<TrackerTombstone>;
      if (typeof obj.id !== "string" || !obj.id.trim()) continue;
      const deletedAt = new Date(obj.deletedAt ?? "");
      if (Number.isNaN(deletedAt.getTime())) continue;
      if (deletedAt.getTime() < cutoff) continue;
      valid.push({ id: obj.id.trim(), deletedAt: deletedAt.toISOString() });
    }
    return valid.slice(0, MAX_TRACKER_TOMBSTONES);
  } catch {
    return [];
  }
}

function saveTrackerTombstones(tombstones: TrackerTombstone[]): void {
  if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
    return;
  }
  try {
    globalThis.localStorage.setItem(
      STORAGE_KEY_TRACKER_TOMBSTONES,
      JSON.stringify(tombstones.slice(0, MAX_TRACKER_TOMBSTONES))
    );
  } catch {
    // Quota / disabled localStorage — in-memory + IndexedDB state remains.
  }
}

function getTrackerTombstoneMap(): Map<string, string> {
  return new Map(
    loadTrackerTombstones().map((t) => [t.id, t.deletedAt] as const)
  );
}

function recordTrackerDeletion(id: string): void {
  const tombstones = loadTrackerTombstones().filter((t) => t.id !== id);
  tombstones.unshift({ id, deletedAt: new Date().toISOString() });
  saveTrackerTombstones(tombstones);
}

function clearTrackerTombstone(id: string): void {
  const tombstones = loadTrackerTombstones().filter((t) => t.id !== id);
  saveTrackerTombstones(tombstones);
}

function applyTombstones(items: TrackerItem[]): TrackerItem[] {
  const tombstones = getTrackerTombstoneMap();
  if (tombstones.size === 0) return items;
  return items.filter((item) => !tombstones.has(item.id));
}

function trackerListsEqual(a: TrackerItem[], b: TrackerItem[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (item, i) => item.id === b[i].id && item.updatedAt === b[i].updatedAt
  );
}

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
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (isoMatch) {
    // Reject impossible calendar dates such as 2026-02-30 or 2026-13-99,
    // which a shape-only regex would accept verbatim.
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (month < 1 || month > 12 || day < 1) return undefined;
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    if (day > daysInMonth) return undefined;
    return trimmed;
  }
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toISOString().slice(0, 10);
}

/**
 * Sanitizes an imported updatedAt: malformed or future (> 5 min clock skew)
 * values fall back to now, unless strict import mode rejects the row.
 */
function sanitizeUpdatedAt(raw: unknown, strict = false): string {
  const now = new Date();
  const nowIso = now.toISOString();
  if (typeof raw !== "string" || !raw.trim()) return nowIso;
  const parsed = new Date(raw.trim());
  if (Number.isNaN(parsed.getTime())) {
    if (strict) {
      throw new Error("Date de mise à jour invalide dans l’entrée importée.");
    }
    return nowIso;
  }
  if (parsed.getTime() > now.getTime() + 5 * 60 * 1000) {
    if (strict) {
      throw new Error("Date de mise à jour future dans l’entrée importée.");
    }
    return nowIso;
  }
  return parsed.toISOString();
}

export function normalizeTrackerItemInput(
  // `episodeNumber` accepte aussi une chaîne (« 3 ») : les lignes importées
  // (JSON / CSV) la portent souvent en texte. `Omit` est nécessaire : sans
  // lui, l'intersection réduirait le type à `number` et le test
  // `typeof === "string"` serait mort (`never`, TS2339 sur `.trim()`).
  input: Omit<Partial<TrackerItem>, "episodeNumber"> & {
    title: string;
    episodeNumber?: number | string;
  },
  options?: { strictImport?: boolean }
): TrackerItem {
  const title = (input.title || "").trim();
  if (!title) {
    throw new Error("Le titre du sujet est obligatoire.");
  }
  const urlCheck = validateTiktokUrl(input.tiktokUrl);
  if (!urlCheck.ok) {
    throw new Error(urlCheck.error);
  }
  // In strict import mode, a present-but-invalid status/format is a corrupt
  // row and must fail loudly instead of being silently coerced to a default.
  if (options?.strictImport && input.status !== undefined && !isValidTrackerStatus(input.status)) {
    throw new Error("Statut invalide dans l’entrée importée.");
  }
  if (options?.strictImport && input.format !== undefined && !isValidTrackerFormat(input.format)) {
    throw new Error("Format invalide dans l’entrée importée.");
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
  // Optional series fields — backward compatible: items without them keep
  // working, and invalid values are dropped instead of failing the row.
  const seriesName =
    typeof input.seriesName === "string" && input.seriesName.trim()
      ? input.seriesName.trim().slice(0, 80)
      : undefined;
  let episodeNumber: number | undefined;
  if (
    typeof input.episodeNumber === "number" &&
    Number.isInteger(input.episodeNumber) &&
    input.episodeNumber >= 1
  ) {
    episodeNumber = input.episodeNumber;
  } else if (
    typeof input.episodeNumber === "string" &&
    /^\d+$/.test(input.episodeNumber.trim())
  ) {
    const parsed = Number(input.episodeNumber.trim());
    if (parsed >= 1) episodeNumber = parsed;
  }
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
    ...(seriesName ? { seriesName } : {}),
    ...(episodeNumber !== undefined ? { episodeNumber } : {}),
    format,
    stylePreset,
    status,
    ...(plannedDate ? { plannedDate } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    ...(urlCheck.value ? { tiktokUrl: urlCheck.value } : {}),
    notes: typeof input.notes === "string" ? input.notes.trim() : "",
    updatedAt: sanitizeUpdatedAt(input.updatedAt, options?.strictImport ?? false),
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
    // A deletion recorded in another tab must never resurrect on load.
    return sortTrackerItems(applyTombstones(valid));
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
  } else {
    // Self-heal a stale in-memory cache against tombstones recorded by
    // another tab since this tab last loaded.
    const pruned = applyTombstones(memoryTrackerCache);
    if (pruned.length !== memoryTrackerCache.length) {
      memoryTrackerCache = sortTrackerItems(pruned);
      writeLocalStorageItems(memoryTrackerCache);
    }
  }
  return [...memoryTrackerCache];
}

export async function hydrateTrackerFromIndexedDb(): Promise<TrackerItem[]> {
  // Read localStorage fresh (not the in-memory cache): another tab may have
  // changed it since this tab last loaded, and that change is exactly what
  // cross-tab invalidation must pick up.
  const fromLocal = readLocalStorageItems();
  const fromDbRaw = await idbGetAllTrackerItems();
  const tombstones = getTrackerTombstoneMap();
  // Purge tombstoned copies from IndexedDB so a deleted item can never be
  // resurrected from the database on a later hydrate.
  for (const rawItem of fromDbRaw) {
    if (rawItem && typeof rawItem.id === "string" && tombstones.has(rawItem.id)) {
      void idbDeleteTrackerItem(rawItem.id);
    }
  }
  const fromDb = fromDbRaw.filter(
    (item) => item && typeof item.id === "string" && !tombstones.has(item.id)
  );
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
  const sorted = sortTrackerItems(applyTombstones(Array.from(merged.values())));
  // Only rewrite localStorage when the merged list actually changed: an
  // unconditional write would fire a storage event in other tabs on every
  // hydrate and ping-pong between tabs.
  const previous = memoryTrackerCache ?? [];
  memoryTrackerCache = sorted;
  if (!trackerListsEqual(previous, sorted)) {
    writeLocalStorageItems(sorted);
  }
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
  // Explicitly (re)creating an item lifts its deletion tombstone.
  clearTrackerTombstone(normalized.id);
  const current = loadTrackerItems();
  const next = sortTrackerItems([
    normalized,
    ...current.filter((item) => item.id !== normalized.id),
  ]);
  memoryTrackerCache = next;
  writeLocalStorageItems(next);
  void idbSaveTrackerItem(normalized);
  notifyTrackerChanged();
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
  notifyTrackerChanged();
  return updated;
}

export function deleteTrackerItem(id: string): boolean {
  const current = loadTrackerItems();
  const next = current.filter((item) => item.id !== id);
  if (next.length === current.length) return false;
  memoryTrackerCache = next;
  // Record the deletion before persisting, so a concurrent hydrate in
  // another tab cannot re-merge the item from IndexedDB.
  recordTrackerDeletion(id);
  writeLocalStorageItems(next);
  void idbDeleteTrackerItem(id);
  notifyTrackerChanged();
  return true;
}

export function replaceAllTrackerItems(items: TrackerItem[]): TrackerItem[] {
  const tombstones = getTrackerTombstoneMap();
  const deduped = new Map<string, TrackerItem>();
  for (const item of items) {
    const normalized = normalizeTrackerItemInput(item);
    const deletedAt = tombstones.get(normalized.id);
    if (deletedAt) {
      // A tombstoned item is only resurrected by strictly newer data
      // (e.g. an explicit re-import of a newer backup); otherwise the
      // deletion stands.
      if (normalized.updatedAt.localeCompare(deletedAt) <= 0) continue;
      clearTrackerTombstone(normalized.id);
    }
    deduped.set(normalized.id, normalized);
  }
  const sorted = sortTrackerItems(Array.from(deduped.values()));
  memoryTrackerCache = sorted;
  writeLocalStorageItems(sorted);
  void idbSaveAllTrackerItems(sorted);
  notifyTrackerChanged();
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
    // Guard against unknown statuses (e.g. un-normalized imported data):
    // without this, counts[status] is NaN and adds a stray key.
    if (!isValidTrackerStatus(item.status)) continue;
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
  notifyTrackerChanged();
  return { items: [...next], addedCount: added.length };
}

/**
 * Neutralizes spreadsheet formula injection prefixes (=, +, -, @, tab, CR)
 * and applies RFC 4180 CSV quoting.
 */
export function neutralizeCsvCell(raw: unknown): string {
  const text = raw === null || raw === undefined ? "" : String(raw);
  // Strip leading whitespace/newlines and '|' before the formula check:
  // "=…", " =…", "\n=…" and "|=…" are all formula-injection attempts.
  const stripped = text.replace(/^[\s|]+/, "");
  const needsPrefix = /^[=+\-@\t\r]/.test(stripped);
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
    "Série",
    "Épisode",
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
        item.seriesName ?? "",
        item.episodeNumber !== undefined ? String(item.episodeNumber) : "",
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

export interface TrackerBackupImportReport {
  items: TrackerItem[];
  skipped: number;
}

export function parseTrackerBackupJsonWithReport(
  rawJson: string
): TrackerBackupImportReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson) as unknown;
  } catch {
    throw new Error("Fichier JSON de suivi invalide : JSON mal formé.");
  }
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
  let skipped = 0;
  for (const rawItem of candidates) {
    if (!rawItem || typeof rawItem !== "object") {
      skipped += 1;
      continue;
    }
    const obj = rawItem as Partial<TrackerItem>;
    if (typeof obj.title !== "string" || !obj.title.trim()) {
      skipped += 1;
      continue;
    }
    try {
      // Strict import: invalid status/format or a spoofed updatedAt
      // rejects this row instead of silently coercing it.
      const normalized = normalizeTrackerItemInput(
        { ...obj, title: obj.title },
        { strictImport: true }
      );
      deduped.set(normalized.id, normalized);
    } catch {
      skipped += 1;
      continue;
    }
  }
  return { items: sortTrackerItems(Array.from(deduped.values())), skipped };
}

export function parseTrackerBackupJson(rawJson: string): TrackerItem[] {
  return parseTrackerBackupJsonWithReport(rawJson).items;
}

/**
 * Non-blocking editorial warning: a script that opens with a question
 * headline should answer it in its closing line.
 *
 * Headline / closing source, verified in `src/lib/scriptEngine/`:
 * `BroadcastScriptResult` — `hooks[selectedHookIndex].text` is the opening
 * headline and `closingSynthesis` (fallback: the `CLOSING` beat's
 * `spokenText`) is the closing line. The linked generation's manuscript
 * (`tab.manuscript.segments[].text`) has the same shape: first segment =
 * opening, last segment = closing.
 *
 * This is a warning only — it never blocks an export (P0-A gates are the
 * only export blockers). The check is a keyword-overlap heuristic: if the
 * closing shares no content word (≥ 3 letters, stopwords removed) with the
 * question headline, the headline is treated as unanswered.
 */
const FRENCH_QUESTION_STARTERS = [
  "est-ce que",
  "est-ce qu",
  "pourquoi",
  "comment",
  "qu'est-ce",
  "qui ",
  "quoi ",
  "où ",
  "quand ",
  "lequel",
  "laquelle",
  "lesquels",
  "lesquelles",
  "combien",
  "est-il",
  "est-elle",
  "est-ce",
  "peut-on",
  "doit-on",
  "faut-il",
  "va-t-on",
  "quels ",
  "quelles ",
];

const FRENCH_CONTENT_STOPWORDS = new Set([
  "les", "des", "une", "est", "sont", "dans", "pour", "avec", "sur", "aux",
  "mais", "cette", "ces", "qui", "que", "quoi", "dont", "plus", "nous",
  "vous", "ils", "elles", "elle", "son", "ses", "leur", "leurs", "tout",
  "tous", "toute", "toutes", "comme", "entre", "sans", "sous", "chez",
  "alors", "donc", "car", "avez", "avons", "ont", "sera", "seront", "peut",
  "peuvent", "doit", "faut", "faire", "dire", "voir",
]);

function tokenizeFrenchContent(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3 && !FRENCH_CONTENT_STOPWORDS.has(token));
}

export function getUnansweredQuestionWarning(
  headline?: string | null,
  closing?: string | null
): string | null {
  const head = (headline ?? "").trim();
  if (!head) return null;
  const headLower = head.toLowerCase();
  const isQuestion =
    head.endsWith("?") ||
    FRENCH_QUESTION_STARTERS.some((starter) => headLower.startsWith(starter));
  if (!isQuestion) return null;
  const shortHead = head.length > 80 ? `${head.slice(0, 80)}…` : head;
  const close = (closing ?? "").trim();
  if (!close) {
    return `Attention : l’accroche pose une question (« ${shortHead} ») mais la conclusion est absente. Vérifiez que la dernière phrase répond bien à la question avant de publier.`;
  }
  const headTokens = new Set(tokenizeFrenchContent(head));
  const answered = tokenizeFrenchContent(close).some((token) =>
    headTokens.has(token)
  );
  if (answered) return null;
  return `Attention : l’accroche pose une question (« ${shortHead} ») que la conclusion ne semble pas résoudre. Vérifiez que la dernière phrase répond bien à la question avant de publier.`;
}

/** Minimal structural shape of a Pass 2 broadcast script — no import of
 *  `scriptEngine` (which pulls in the Ollama client) is needed here. */
export interface BroadcastScriptQuestionInput {
  hooks?: Array<{ text?: string | null } | null> | null;
  selectedHookIndex?: number | null;
  beats?: Array<{ role?: string | null; spokenText?: string | null } | null> | null;
  closingSynthesis?: string | null;
}

export function checkBroadcastScriptQuestionAnswered(
  script: BroadcastScriptQuestionInput | null | undefined
): string | null {
  if (!script) return null;
  const hooks = Array.isArray(script.hooks) ? script.hooks : [];
  const selected =
    typeof script.selectedHookIndex === "number"
      ? hooks[script.selectedHookIndex]
      : undefined;
  const beats = (Array.isArray(script.beats) ? script.beats : []).filter(
    (beat): beat is { role?: string | null; spokenText?: string | null } =>
      Boolean(beat)
  );
  const hookBeat = beats.find((beat) => beat.role === "HOOK");
  const headline = (
    selected?.text ??
    hookBeat?.spokenText ??
    beats[0]?.spokenText ??
    ""
  ).trim();
  const closingBeats = beats.filter((beat) => beat.role === "CLOSING");
  const closing = (
    script.closingSynthesis ??
    closingBeats[closingBeats.length - 1]?.spokenText ??
    beats[beats.length - 1]?.spokenText ??
    ""
  ).trim();
  return getUnansweredQuestionWarning(headline, closing);
}
