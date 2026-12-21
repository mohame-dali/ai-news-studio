# Phase 2 Implementation Report — Multi-Story Editorial Workflow

## 1. Initial Audit Findings (Pre-Phase 2 Codebase)

Inspection of `EditPage.tsx`, `storage.ts`, `globalState.ts`, `EditorialWorkspace.tsx`, `PreviewOutput.tsx`, `DownloadModal.tsx`, `scriptFingerprint.ts`, `SortableTabs.tsx`, `AddFetchedArticle.tsx`, and `editionBuilder.ts` revealed five concrete multi-story defects:

1. **Hardcoded `data[0]` Editorial Status Updates (`EditPage.tsx` & `storage.ts`)**
   - `EditPage.handleUpdateEditorialStatus` did not pass the active tab identifier to `storage.updateEditorialStatus`.
   - `storage.updateEditorialStatus` hardcoded `existing.data[0].editorialStatus`, `existing.data[0].approvedScriptSnapshot`, `existing.data[0].revisions`, and overwrote `existing.editorialStatus = status`. Approving Story 2 wrote Story 2's snapshot onto Story 1 (`data[0]`), leaving Story 2 unapproved and corrupting Story 1's snapshot.

2. **Broken & Order-Sensitive Script Fingerprinting (`scriptFingerprint.ts` & `EditPage.tsx` & `PreviewOutput.tsx`)**
   - `generateScriptFingerprint(tabs)` emitted `"{tabIndex}:{segIndex}:{text}"` across all tabs, whereas `createScriptSnapshot([tab])` emitted raw `["{text}"]` strings. Consequently `currentFingerprint !== approvedFingerprint` was always true even without edits.
   - `generateScriptFingerprint` included `tabIndex`, which meant reordering stories would have invalidated unchanged stories.
   - `EditPage.tsx` only checked `if (existing.editorialStatus === "approved")`, meaning individually approved stories inside a partially approved Daily Edition were never revalidated or invalidated upon editing.
   - `PreviewOutput.tsx` only checked `existing.data[0]?.approvedScriptSnapshot` when clicking Export.

3. **Tab Tracking & Store Sync Gaps (`EditPage.tsx`, `globalState.ts`, `AddFetchedArticle.tsx`)**
   - `EditPage` tracked `selectedTabKey` locally using an array-index fallback (`tab-${t.name}`) when `uniqueId` was absent, never updated `globalState.currentTabIndex` or `globalState.edition` on load/switch/reorder, and had a load `useEffect` depending on `generationId` that could trigger redundant reloads.
   - `AddFetchedArticle.tsx` did not assign `storyId` or `manuscript.meta.uniqueId` on newly added tabs.

4. **Missing Daily Edition Navigation Overview**
   - `SortableTabs` displayed only truncated titles without story order, category, editorial status, or per-story approval state.

5. **Execution-Path Export Gating Gap (`DownloadModal.tsx`)**
   - `DownloadModal.handleDownload` checked `isApproved` (`tabs.every(t => t.editorialStatus === "approved")`) without verifying non-empty valid scripts or validating per-story approval fingerprints at export execution time.

---

## 2. Files Modified & Created

### Created
1. **`src/lib/editorialGate.ts`**
   - Pure edition readiness & export-gating engine: `hasValidStoryScript()`, `evaluateStoryReadiness()`, `deriveEditionEditorialStatus()`, `evaluateEditionGate()`, and `validateExportExecution()`.
   - Enforces all five mandatory edition export conditions: `>= 1` story, valid non-empty script per story, completed editorial review (`approved`), individual approval per story, and intact approval fingerprint.
2. **`src/components/EditPage/EditionStoryNav.tsx`**
   - Story navigation panel rendered inside the existing editor for multi-story projects / Daily Editions (`tabs.length > 1 || edition?.isDailyEdition`).
   - Displays story order (`#1`..`#N`), story title, category badge, editorial status tag, approval state (`Approuvé` / `Non approuvé` / `Script vide`), edition progress bar, `"Sujet suivant à valider"` quick-jump button, direct story selection, and Up/Down reorder buttons.

### Modified
1. **`src/types/index.ts`**
   - Added backward-compatible optional fields to `Tab`: `storyId?: string`, `approvedFingerprint?: string`, and `approvedAt?: string`.
2. **`src/lib/scriptFingerprint.ts`**
   - Added `getTabStoryId()`, `ensureUniqueTabStoryIds()`, `computeTabScriptFingerprint()`, `computeTabMetadataFingerprint()`, `computeTabApprovalFingerprint()`, and `isTabApprovalValid()`.
   - Fingerprints are scoped per story and intentionally exclude array index (`tabIndex`) and `storyOrder` so reordering stories never invalidates unchanged stories, while script edits and source/editorial metadata changes invalidate only the modified story.
   - Maintained legacy compatibility for pre-Phase-2 tabs having `approvedScriptSnapshot` without `approvedFingerprint`.
3. **`src/lib/storage.ts`**
   - Replaced hardcoded `data[0]` assumptions with `findTabIndexByTarget()`, `applyTabEditorialStatus()`, and `revalidateApprovedTabs()`.
   - Updated `updateEditorialStatus(id, status, note, scriptSnapshot, targetStoryKeyOrIndex)` to update only the targeted story tab and derive `existing.editorialStatus` via `evaluateEditionGate()`.
   - Updated `updateGenerationData()` to normalize story IDs, revalidate approved tabs per story, derive edition status, and preserve `edition` metadata (`storyCount`, `selectedCategories`) and `originalArticle` without overwriting multi-story state.
4. **`src/components/EditPage/EditPage.tsx`**
   - Bound `EditorialWorkspace.onUpdateStatus` to each tab's stable `storyId`.
   - Merged latest Ant Design `Form` values before applying status updates, adding articles, or reordering stories so unsaved edits are never lost across story switches or approvals.
   - Synced `globalState.currentTabIndex` and `globalState.edition` on load, tab switch, and reorder.
   - Updated auto-save effect to run `revalidateApprovedTabs()` independently per story, updating only the invalidated tab's status fields in Form while preserving active input focus.
   - Enhanced `SortableTabs` tab labels with order `#N` and readiness icons (`CheckCircleFilled`, `ClockCircleOutlined`, `ExclamationCircleOutlined`) and integrated `EditionStoryNav`.
5. **`src/components/EditPage/EditorialWorkspace.tsx`**
   - Added optional `storyOrder` / `totalStories` header badges and story title inside the certification modal.
   - Guarded `"Valider pour production"` against empty/invalid scripts via `hasValidStoryScript()`.
6. **`src/components/EditPage/Preview/PreviewOutput.tsx`**
   - Switched export readiness and click-time validation to `evaluateEditionGate()` and `revalidateApprovedTabs()`, surfacing per-story blocking reasons in the preview warning alert and invalidating only affected stories if modified before export.
7. **`src/components/EditPage/Preview/DownloadModal.tsx`**
   - Wired `evaluateEditionGate()` into UI option disabling/alerts and `validateExportExecution()` + `revalidateApprovedTabs()` into `handleDownload()` right before TTS, canvas rendering, and MP4/audio export.
   - Preserved `"Projet AI News Studio"` JSON archive export as an editable backup.
8. **`src/lib/editionBuilder.ts`, `src/components/EditPage/AddFetchedArticle.tsx`, `src/components/StartPage/StartPage.tsx`**
   - Populated explicit `storyId` on newly created edition tabs, added articles, and single-story tabs.

---

## 3. Per-Story Editing, Approval, Persistence & Export Gate Summary

- **Independent Per-Story Editing & Approval**: Every story tab resolves a position-independent `storyId` (`storyId || meta.uniqueId || ...`). Switching tabs preserves all in-memory form fields (`forceRender: true` + shared `Form`). Approving or revoking one story writes `editorialStatus`, `approvedScriptSnapshot`, `approvedFingerprint`, `approvedAt`, and `revisions` exclusively onto that story's tab and persists immediately to `localStorage`.
- **Approval Integrity**: `computeTabApprovalFingerprint()` hashes both script fields (title, segment IDs, segment texts, narration/display text items) and source/editorial metadata (`articleUrl`, `byline`, `pubdate`, `isSensitive`, `category`, `eventDate`, `sources`, `originalArticle`), while excluding `storyOrder` and array position. Reordering stories updates `storyOrder` without affecting any tab's approval validity; editing Story 3's script or Story 2's source metadata invalidates only that specific story.
- **Edition-Level State & Strict Export Gate**: `GenerationRecord.editorialStatus` is derived strictly from `evaluateEditionGate(tabs)`. Both UI controls (`PreviewOutput`, `DownloadModal` radio options/alerts) and actual execution (`PreviewOutput.handleDownloadClick`, `DownloadModal.handleDownload` via `validateExportExecution`) enforce that all publication exports require `tabs.length > 0`, valid non-empty scripts on every tab, `editorialStatus === "approved"` on every tab, and intact per-tab fingerprints.
- **Compatibility Measures**:
  - Pre-Phase-2 approved tabs that lack `approvedFingerprint` fall back to exact segment comparison against `approvedScriptSnapshot`.
  - Phase 1 editions lacking `storyId` are normalized transparently via `ensureUniqueTabStoryIds()` on load.
  - Legacy `"monde"` category values normalize to `"international"` via `normalizeNewsCategory()`.
  - Single-story workflows keep their exact creation, preview, approval, and export flow (`EditionStoryNav` stays hidden when `tabs.length === 1` and not a Daily Edition).

---

## 4. Verification Executed & Results

1. **TypeScript Lint (`npm run lint` / `tsc --noEmit`)**: **Passed** (exit code `0`).
2. **Production Build (`npm run build` / `tsc && vite build`)**: **Passed** (`compile_applet` succeeded cleanly).
3. **Vite SSR Multi-Story Integration Scenario Suite (executed against `src/lib/storage.ts`, `src/lib/editorialGate.ts`, `src/lib/scriptFingerprint.ts`, `src/types/index.ts` with persistent in-memory `localStorage` simulation)**:
   - **Scenario 1**: Approving Story 1 leaves Stories 2–5 unapproved and edition unapproved — **Passed**.
   - **Scenario 2**: Approving all 5 stories makes edition export eligible (`validCount === 5`, `canExport === true`) — **Passed**.
   - **Scenario 3**: Editing Story 3's script after approval invalidates only Story 3; editing Story 2's `originalArticle.content` invalidates only Story 2 — **Passed**.
   - **Scenario 4**: Reordering all 5 stories preserves approval attachments on their respective `storyId`s with zero false invalidations — **Passed**.
   - **Scenario 5**: Reloading from `localStorage` (`getGeneration`) preserves all 5 story statuses, order, and revisions — **Passed**.
   - **Scenario 6**: Reopening a simulated Phase 1 edition (without `storyId`, without `approvedFingerprint`, with legacy `"monde"` category) normalizes `"monde"` → `"international"` and applies independent per-story approval cleanly — **Passed**.
   - **Scenario 7**: `validateExportExecution` rejects export on unapproved edition (`Vertical`) — **Passed**.
   - **Scenario 8**: `validateExportExecution` allows export once all 5 stories are approved and valid — **Passed**.
   - **Scenario 9**: Single-story sample (`arctic-climate-summit`) and legacy pre-Phase-2 approved snapshot validation both work and still reject post-approval text edits — **Passed**.
4. **Dev Server Restart**: `restart_dev_server` completed cleanly on port 3000.

---

## 5. Known Limitations & Remaining Scope

- **No Headless Browser E2E Click / MediaRecorder Run**: All scenario tests ran directly against the real TypeScript storage/gate/fingerprint modules via Vite SSR with simulated `localStorage`; full interactive React DOM click flows and browser `MediaRecorder` + FFmpeg `/api/transcode` runs on a 5-story edition were not executed in a headless browser session.
- **Test Runner**: `vitest` remains absent from `package.json` (no packages added per Phase 2 rules).
- **No Remaining Critical Phase 2 Bugs Identified**: All `data[0]` multi-tab editorial assumptions in `EditPage.tsx`, `storage.ts`, `PreviewOutput.tsx`, and `scriptFingerprint.ts` have been eliminated. Phase 3 features (Remotion integration, new templates/renderers) remain intentionally unimplemented.
