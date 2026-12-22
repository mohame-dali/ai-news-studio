# Phase 1 Implementation Report — Newsroom & Daily Edition Builder

## 1. Objective & Scope

Phase 1 evolved the `StartPage` entry desk of **AI News Studio** into a 6-category French daily newsroom and Daily Edition Builder while preserving:
- All existing single-story creation workflows (`loadManuscript` and single-card quick launch)
- Current local playback (`VideofyPlayer`), video export, and editorial approval safety gates
- Existing application architecture (no Remotion, no Phase 2/3 changes, no new npm dependencies, no Git commands)

---

## 2. Files Modified

1. **`src/types/index.ts`**
   - Added `NEWS_CATEGORIES`: `"france" | "europe" | "international" | "economie" | "technologie" | "societe"`, `NewsCategory`, `LegacyNewsRegion`, and `normalizeNewsCategory()` (normalizing `"monde"` → `"international"` and stripping diacritics).
   - Added `ClusterArticle` and `EditionMetadata` interfaces.
   - Extended `ArticleSourceData` (`eventDate`, `category`, `corroboratingSources`), `NewsGroupItem` (`eventDate`, `category`, `clusterArticles`), `RankedNewsItem` (`category: NewsCategory`), `Tab` (`category`, `eventDate`, `clusterArticles`, `storyOrder`), and `ProjectOption` (`isDailyEdition`, `storyCount`, `editionDate`) with backward-compatible optional fields.

2. **`src/lib/storage.ts`**
   - Fixed `storage.getGeneration(id)` so unknown IDs return `null` instead of falling back to another generation (`all[keys[0]]`).
   - Added optional `edition?: EditionMetadata` to `GenerationRecord`.
   - Updated `saveGeneration()` to persist edition metadata (`isDailyEdition`, `storyCount`, `editionDate`) in `ProjectOption` for recent-project cards.
   - Hardened `updateGenerationData()` so multi-tab editions never get marked `editorialStatus: "approved"` unless **every** tab in `data` has `editorialStatus === "approved"`.

3. **`src/state/globalState.ts`**
   - Added optional `edition?: EditionMetadata` and `setEdition` action to `GlobalStoreState` for tracking active daily edition metadata without altering existing tab/config flows.

4. **`src/config/newsSources.json`**
   - Preserved the 6 existing working sources (`lemonde-une`, `bfmtv-news`, `google-news-fr`, `touteleurope`, `lemonde-monde` → `international`, `france24-fr` → `international`).
   - Added 10 live-validated French RSS feeds covering `europe`, `economie`, `technologie`, and `societe`:
     - `franceinfo-europe` (`https://www.francetvinfo.fr/monde/europe.rss`)
     - `lemonde-economie` (`https://www.lemonde.fr/economie/rss_full.xml`)
     - `franceinfo-economie` (`https://www.francetvinfo.fr/economie.rss`)
     - `bfmtv-economie` (`https://www.bfmtv.com/rss/economie/`)
     - `lemonde-pixels` (`https://www.lemonde.fr/pixels/rss_full.xml`)
     - `numerama` (`https://www.numerama.com/feed/`)
     - `franceinfo-tech` (`https://www.francetvinfo.fr/internet.rss`)
     - `lemonde-societe` (`https://www.lemonde.fr/societe/rss_full.xml`)
     - `franceinfo-societe` (`https://www.francetvinfo.fr/societe.rss`)
     - `bfmtv-societe` (`https://www.bfmtv.com/rss/societe/`)
   - Note: Candidate feed `https://www.vie-publique.fr/actualites.xml` failed live RSS validation (`Feed not recognized as RSS 1 or 2.`) and was intentionally excluded.

5. **`plugins/viteScrapingPlugin.ts`**
   - Added 6-category normalization (supporting `"monde"` → `"international"` and all 6 French newsroom categories).
   - Retained full `clusterArticles[]` metadata on deduplicated groups and promoted direct publisher URLs over `news.google.com` aggregator links as the representative article link when corroborating sources exist.
   - Added `extractEventDateHint()` to surface French/ISO event date mentions (`eventDate`) on news items.
   - Added disk persistence for custom RSS feeds via `loadCustomSources()` / `saveCustomSource()` (stored in `data/custom-sources.json` or `NEWS_CUSTOM_SOURCES_FILE`), surviving Vite restarts; exposed `GET /api/news/sources` and `POST /api/news/sources` (with live RSS validation before saving).

6. **`src/lib/newsroom.ts`**
   - Updated Zod schemas, `groupNews()`, `selectDiverse()`, `automaticRanking()`, and `applyRatings()` to support all 6 categories (`france`, `europe`, `international`, `economie`, `technologie`, `societe`) plus backward-compatible `"monde"` normalization, while preserving `clusterArticles` and `eventDate`.

7. **`src/services/ollamaClient.ts`**
   - Updated `rankNewsWithOllama()` prompt and Zod response validation to rank across all 6 categories with French citizen editorial relevance criteria.
   - Removed the rethrow when Ollama is unreachable so `fallbackRanking()` always succeeds gracefully offline/without Ollama.
   - Removed the 5-item cap: `rankNewsWithOllama()` returns **all** deduplicated items along with `suggestedIds` for the top 5 diverse picks.

8. **`src/components/EditPage/Preview/PreviewOutput.tsx` & `src/components/EditPage/Preview/DownloadModal.tsx`**
   - Tightened `isApproved` export check from `tabs[0]?.editorialStatus === "approved"` to `tabs.length > 0 && tabs.every((tab) => tab.editorialStatus === "approved")` so unapproved multi-tab daily editions cannot enable video download/export if only Tab 0 was approved.

9. **`src/components/StartPage/StartPage.tsx`**
   - Integrated the 6-category `NewsroomQueue` and 5-story `EditionTray` workspace alongside the preserved single-story creation form (`loadManuscript`), single-card quick launch (`startFromNewsCard`), and recent projects/editions grid.

---

## 3. Files Created

1. **`src/components/StartPage/NewsroomQueue.tsx`**
   - Renders `"Toutes"` + 6 category filter tabs with live item counts, keyword search (matching title, source, related sources, and cluster titles), full untruncated deduplicated list, `pubDate` & `eventDate` badges, direct `"Source d'origine"` links, duplicate cluster inspection modal (listing every article/source/URL/date in the cluster), custom RSS feed registration modal (`POST /api/news/sources`), edition selection checkboxes (max 5), `"Pré-sélectionner 5 sujets"`, `"Sujet seul"` quick-launch button, and collapsible RSS feed health tags.

2. **`src/components/StartPage/EditionTray.tsx`**
   - Sticky daily edition builder panel (`"Édition du jour — X/5 sujets"`), editable edition title, category distribution tags, manual story reordering (`Up` / `Down`), remove/clear controls, editorial control reminder, and `"Créer l'édition du jour"` CTA with per-story progress indicator.

3. **`src/lib/editionBuilder.ts`**
   - Pure assembly helpers `buildStoryTabFromResult()` and `assembleDailyEdition()` that build ordered multi-tab `GenerationRecord` objects (`data: Tab[]`), preserve `storyOrder`, `category`, `eventDate`, and `clusterArticles`, and isolate per-story extraction/generation failures (retaining successful tabs and reporting failed stories without inventing demo or placeholder stories).

---

## 4. Verification & Checks Performed

1. **TypeScript Lint (`npm run lint` / `tsc --noEmit`)**:
   - **Result**: Passed (exit code `0`, zero TypeScript errors).
2. **Production Build (`npm run build` / `tsc && vite build`)**:
   - **Result**: Passed (`compile_applet` succeeded cleanly).
3. **Unit Test Runner (`npm test` / `vitest run`)**:
   - **Result**: Failed (`sh: 1: vitest: not found`). `vitest` is not present in `package.json`, and `src/test/setup.ts` referenced by `vitest.config.ts` does not exist in the repository. No packages were installed due to strict Phase 1 constraints. (`pytest` is also not installed in the container.)
4. **Dev Server & Live Runtime Integration Checks (Port 3000 + Vite SSR)**:
   - Verified `storage.getGeneration("id-inexistant-xyz") === null`.
   - Verified custom RSS source persistence (`saveCustomSource` / `loadCustomSources` / `loadConfiguredSources`) to disk and recovery across reloads.
   - Verified `groupSimilarNews` & `groupNews` deduplication, `clusterArticles` retention, and direct-publisher link promotion over `news.google.com`.
   - Verified `rankNewsWithOllama` offline fallback preserves all deduplicated items (12 test items returned untruncated) and generates 5 diverse `suggestedIds`.
   - Verified `assembleDailyEdition` preserves exact manual story order (`proj-g-0, proj-g-1, proj-g-3, proj-g-4`) and handles partial failures cleanly (`4/5` kept, `1` error reported, zero placeholder substitution).
   - Verified `updateGenerationData` does not mark a multi-tab edition `"approved"` when only `tabs[0]` is approved.
   - Verified live HTTP endpoints against the restarted port-3000 Vite dev server:
     - `GET /api/news/sources` returned `16` active configured RSS sources.
     - `GET /api/news/trending?refresh=true` returned `255` deduplicated items across all `6` categories (`france`, `europe`, `international`, `societe`, `economie`, `technologie`), including `47` multi-source clusters, with every item having `clusterArticles.length >= 1`.

---

## 5. Known Limitations & Remaining Phase 2 Scope

- **Multi-Tab Editorial Approval UI (Phase 2)**:
  - In `src/components/EditPage/EditPage.tsx` (`handleUpdateEditorialStatus`) and `src/lib/storage.ts` (`updateEditorialStatus`), editorial validation still updates `existing.data[0]` rather than the currently active tab (`tabs[tabIndex]`).
  - Phase 1 intentionally left that editor workflow untouched (per Phase 1 scope) and added export protection in `PreviewOutput.tsx`, `DownloadModal.tsx`, and `updateGenerationData()` so multi-tab editions cannot be marked approved or exported unless every tab is `"approved"`. Full per-tab approval controls in `EditorialWorkspace` / `EditPage` remain to be implemented in **Phase 2**.
- **Single-Run Partial Interactive UI Paths**:
  - `POST /api/news/sources` persistence helpers were verified directly in Node/SSR, and the RSS modal UI is wired cleanly in `NewsroomQueue.tsx`; full headless-browser click testing of the custom RSS modal and edition assembly button with a live local Ollama daemon was not executed in an interactive browser session.
- **No New Dependencies / Single-Story Preservation**:
  - `package.json` and `bun.lock` are unchanged (`0` packages added).
  - Existing single-story generation (`loadManuscript` and `"Sujet seul"` on news cards) continues to produce single-tab projects without edition wrappers.
