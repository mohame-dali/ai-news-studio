import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  clearIndexedDbMemoryFallback,
  configureIndexedDbFactory,
  parseGenerationBackupJson,
  serializeGenerationBackup,
} from "./indexedDbStorage";
import {
  STORAGE_KEY_TRACKER,
  computeTrackerCounts,
  deleteTrackerItem,
  exportTrackerItemsToCsv,
  hydrateTrackerFromIndexedDb,
  loadTrackerItems,
  neutralizeCsvCell,
  parseTrackerBackupJson,
  resetTrackerCacheForTesting,
  saveTrackerItem,
  serializeTrackerBackupJson,
  syncTrackerWithSavedEditions,
  updateTrackerItemStatus,
  validateTiktokUrl,
} from "./topicTracker";

function installMockLocalStorage(): Map<string, string> {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, val: string) => {
        store.set(key, String(val));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
    },
  });
  return store;
}

describe("Local-first French topic & TikTok publishing tracker", () => {
  let lsStore: Map<string, string>;

  beforeEach(() => {
    lsStore = installMockLocalStorage();
    configureIndexedDbFactory(null);
    clearIndexedDbMemoryFallback();
    resetTrackerCacheForTesting();
  });

  it("1. Persists tracker items locally across memory cache reset and hydration", async () => {
    const created = saveTrackerItem({
      title: "Transition énergétique : accord européen",
      editionId: "edition-energie-2026",
      format: "9:16",
      stylePreset: "e24-modern",
      status: "a_faire",
      plannedDate: "2026-12-30",
      tiktokUrl: "https://www.tiktok.com/@ainews/video/1234567890",
      notes: "Vérifier les chiffres clés",
    });

    assert.ok(created.id.startsWith("trk-"));
    assert.ok(lsStore.get(STORAGE_KEY_TRACKER)?.includes("edition-energie-2026"));

    // Reset memory cache and reload from localStorage
    resetTrackerCacheForTesting();
    const reloaded = loadTrackerItems();
    assert.equal(reloaded.length, 1);
    assert.equal(reloaded[0].title, "Transition énergétique : accord européen");
    assert.equal(reloaded[0].format, "9:16");
    assert.equal(reloaded[0].stylePreset, "e24-modern");
    assert.equal(
      reloaded[0].tiktokUrl,
      "https://www.tiktok.com/@ainews/video/1234567890"
    );

    // Hydrate merges IndexedDB memory fallback cleanly
    const hydrated = await hydrateTrackerFromIndexedDb();
    assert.equal(hydrated.length, 1);
    assert.equal(hydrated[0].id, created.id);

    // Delete removes item cleanly
    assert.equal(deleteTrackerItem(created.id), true);
    assert.equal(loadTrackerItems().length, 0);
    assert.equal(deleteTrackerItem("missing-id"), false);
  });

  it("2. Transitions statuses cleanly and auto-stamps publishedAt on publie_tiktok", () => {
    const item = saveTrackerItem({
      title: "IA souveraine en Europe",
      format: "16:9",
      stylePreset: "vox_classic",
      status: "a_faire",
      notes: "",
    });
    assert.equal(item.publishedAt, undefined);

    const s1 = updateTrackerItemStatus(item.id, "script_pret");
    assert.equal(s1?.status, "script_pret");
    assert.equal(s1?.publishedAt, undefined);

    const s2 = updateTrackerItemStatus(item.id, "video_prete");
    assert.equal(s2?.status, "video_prete");
    assert.equal(s2?.publishedAt, undefined);

    const s3 = updateTrackerItemStatus(item.id, "publie_tiktok");
    assert.equal(s3?.status, "publie_tiktok");
    assert.match(s3?.publishedAt ?? "", /^\d{4}-\d{2}-\d{2}$/);

    const counts = computeTrackerCounts(loadTrackerItems());
    assert.deepEqual(counts, {
      total: 1,
      a_faire: 0,
      script_pret: 0,
      video_prete: 0,
      publie_tiktok: 1,
    });
  });

  it("3. Deduplicates saved editions by editionId during sync", () => {
    saveTrackerItem({
      title: "Édition déjà suivie",
      editionId: "ed-1",
      format: "9:16",
      stylePreset: "e24-modern",
      status: "video_prete",
      notes: "",
    });

    const firstSync = syncTrackerWithSavedEditions(loadTrackerItems(), [
      { id: "ed-1", title: "Édition déjà suivie (doublon)", hasScript: true },
      { id: "ed-2", title: "Nouvelle édition 1", format: "9:16", hasScript: true },
      { id: "ed-2", title: "Nouvelle édition 1 (doublon batch)", hasScript: true },
      { id: "ed-3", title: "Nouvelle édition 2", format: "16:9", stylePreset: "vox_modern" },
    ]);

    assert.equal(firstSync.addedCount, 2);
    assert.equal(firstSync.items.length, 3);
    const ed1 = firstSync.items.find((i) => i.editionId === "ed-1");
    const ed2 = firstSync.items.find((i) => i.editionId === "ed-2");
    const ed3 = firstSync.items.find((i) => i.editionId === "ed-3");
    assert.equal(ed1?.status, "video_prete"); // existing preserved
    assert.equal(ed2?.status, "script_pret");
    assert.equal(ed3?.status, "a_faire");
    assert.equal(ed3?.format, "16:9");
    assert.equal(ed3?.stylePreset, "vox_modern");

    const secondSync = syncTrackerWithSavedEditions(loadTrackerItems(), [
      { id: "ed-1", title: "Édition déjà suivie" },
      { id: "ed-2", title: "Nouvelle édition 1" },
      { id: "ed-3", title: "Nouvelle édition 2" },
    ]);
    assert.equal(secondSync.addedCount, 0);
    assert.equal(secondSync.items.length, 3);
  });

  it("4. Strictly rejects unsafe tiktokUrl schemes (javascript:, data:, vbscript:, file:)", () => {
    const valid = [
      "",
      "   ",
      "https://www.tiktok.com/@franceinfo/video/7400000000000000000",
      "http://tiktok.com/@chaine/video/42",
    ];
    for (const url of valid) {
      const res = validateTiktokUrl(url);
      assert.equal(res.ok, true, `Expected valid URL: ${url}`);
    }

    const unsafe = [
      "javascript:alert(1)",
      "JAVASCRIPT:void(0)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "ftp://example.com/video.mp4",
      "not-a-valid-url",
    ];
    for (const bad of unsafe) {
      const res = validateTiktokUrl(bad);
      assert.equal(res.ok, false, `Expected rejection for: ${bad}`);
      assert.throws(() =>
        saveTrackerItem({
          title: "Sujet invalide",
          tiktokUrl: bad,
        })
      );
    }
  });

  it("5. Neutralizes spreadsheet formula injection characters in CSV exports", () => {
    assert.equal(neutralizeCsvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
    assert.equal(neutralizeCsvCell("+1+1"), "'+1+1");
    assert.equal(neutralizeCsvCell("-10+5"), "'-10+5");
    assert.equal(neutralizeCsvCell("@SUM(1+1)"), "'@SUM(1+1)");
    assert.equal(neutralizeCsvCell("\t=1+1"), "'\t=1+1");
    assert.equal(neutralizeCsvCell("\r=1+1"), `"'\r=1+1"`);
    assert.equal(neutralizeCsvCell('Texte "avec", virgule'), '"Texte ""avec"", virgule"');

    const csv = exportTrackerItemsToCsv([
      {
        id: "trk-csv-1",
        title: "=HYPERLINK(\"https://evil.example\",\"Clique\")",
        format: "9:16",
        stylePreset: "e24-modern",
        status: "a_faire",
        notes: "+malicious@formula",
        updatedAt: "2026-12-25T10:00:00.000Z",
      },
    ]);
    assert.ok(csv.includes(`"'=HYPERLINK(""https://evil.example"",""Clique"")"`));
    assert.ok(csv.includes("'+malicious@formula"));
    assert.ok(csv.includes("À faire"));
  });

  it("6. Round-trips tracker JSON backup and stays backward compatible with ProjectBackupEnvelope", () => {
    const item = saveTrackerItem({
      title: "Budget européen 2027",
      editionId: "ed-budget-2027",
      format: "9:16",
      stylePreset: "vox_modern",
      status: "script_pret",
      notes: "Source officielle UE",
    });

    const json = serializeTrackerBackupJson([item]);
    const parsed = parseTrackerBackupJson(json);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].id, item.id);
    assert.equal(parsed[0].title, "Budget européen 2027");

    // Existing ProjectBackupEnvelope without trackerItems still parses cleanly
    const mockGeneration = {
      id: "gen-legacy-check",
      projectId: "gen-legacy-check",
      brandId: "brand-1",
      config: {} as never,
      data: [],
      project: { id: "gen-legacy-check", name: "Test" },
      createdDate: "2026-12-25T00:00:00.000Z",
      updatedAt: "2026-12-25T00:00:00.000Z",
    };
    const oldBackup = serializeGenerationBackup(mockGeneration);
    const parsedOld = parseGenerationBackupJson(oldBackup);
    assert.equal(parsedOld.id, "gen-legacy-check");

    // Envelope with trackerItems also includes them safely
    const withTracker = serializeGenerationBackup(mockGeneration, [item]);
    const parsedEnvelope = JSON.parse(withTracker) as { trackerItems?: unknown[] };
    assert.equal(parsedEnvelope.trackerItems?.length, 1);
    assert.equal(parseGenerationBackupJson(withTracker).id, "gen-legacy-check");
  });
});
