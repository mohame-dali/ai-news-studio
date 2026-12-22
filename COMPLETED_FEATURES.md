# COMPLETED_FEATURES.md — AI News Studio (`videofy-news-studio`)

All items with status **`VERIFIED`** / **`COMPLETED`** through Cycle 9 (implemented and verified against the live codebase and test suites):

1. **Cycle 9 — Responsive Editor Hardening (`0 px` Overflow Across 7 Viewports) (`VERIFIED`)**
   - Removed the `+110 px` mobile horizontal overflow at `390×844` without global `overflow-hidden`: wrapped `EditPage.tsx` top navbar (`wrap="wrap" gap="small"`), stacked `Segment.tsx` drag handle + media thumbnail above content on `< 640px` (`flex-col sm:flex-row min-w-0`), wrapped `Segment.tsx` B-Roll button & `AudioRecorder`/action footer, and changed `EditorialWorkspace.tsx` angle text to `max-w-full sm:max-w-[440px]`.
   - Verified `0 px` document horizontal overflow across `375×812`, `390×844`, `430×932`, `768×1024`, `1024×768`, `1366×768`, and `1920×1080` in real Chromium (`EM-1`).

2. **Cycle 9 — Certified Production MP4 Export Verification & Approval Integrity (`VERIFIED` server path)**
   - Verified real certified production path (`POST /api/export/authorize` → `POST /api/transcode` with `isDraft: false`, synthetic 5/5 approved edition, JPEG frames & 48 kHz WAV): **Vertical `1080×1920`** (`h264/aac`, `2.000s`, `-14.0 LUFS`, `50,530 B`) and **Horizontal `1920×1080`** (`h264/aac`, `2.000s`, `-14.0 LUFS`, `50,522 B`), `0` leaked `/tmp/ainews-transcode-*` directories, and HTTP `403` on unauthorized direct `POST /api/transcode`.
   - Expanded `src/lib/cycle8ExportModalRegression.test.ts` to `7/7` tests covering `0/5`, `3/5`, `5/5`, post-approval edit, source attribution mutation, media replacement, provenance change, stale canonical/legacy approval fingerprint, and unauthorized/tampered token consumption.

3. **Cycle 8 — Export & Download Modal Viewport Repair & Per-Subject Compaction (`VERIFIED`)**
   - Fixed `.export-download-modal` CSS (`max-height: calc(100dvh - 32px)`, flex-column container, pinned header/footer, single scrollable `.ant-modal-body`, locked wrapper scroll) and grouped blockers into **5 compact rows** with expandable secondary lock details and editable filename input.

4. **Cycle 7 — Zero-Skip Browser E2E Coverage (`C7-P0-E2E`)**
   - Diagnosed both skipped Cycle 6 checks (`C6-2` & `C6-3`) as accessible-name selector mismatches in `scripts/e2e-playwright.mjs`: `SegmentVisualIntelligencePanel.tsx` sets explicit `aria-label` attributes (`Afficher les détails visuels et la provenance du segment 1` and `Rechercher des alternatives média pour le segment 1`) overriding visible text matching.
   - Updated both selectors to match real accessible names, removed silent skipping, and added `C7-1` verifying the Openverse 60s degraded-mode alert inside `ReplaceMedia`: **`23/23` PASS, `0` skipped, `0` failed**.

2. **Cycle 7 — Dev Server Bind-Exposure Security (`C7-P0-SEC`)**
   - Exported `evaluateDevBindExposure()` from `vite.config.ts` (handling `127.0.0.1`, `localhost`, `::1`, `[::1]`, `::ffff:127.0.0.1`, `0.0.0.0`, `::`, LAN IPs, boolean `true`, and whitespace-only tokens), honored `HOST` env override, and added `"dev:local": "vite --host 127.0.0.1 --port 3000"` in `package.json` while keeping `"dev"` on port 3000.
   - Confirmed zero wildcard `Access-Control-Allow-Origin` headers across `server/` and `server.ts`, and confirmed HTTP `401` enforcement across protected routes when `STUDIO_ACCESS_TOKEN` is set.

3. **Cycle 7 — Openverse HTTP 429 Resilience & UI Notice (`C7-P1-OPENVERSE`)**
   - Added `getOpenverseCooldownRemainingSec()` in `server/handlers/mediaHandler.ts`; `/api/media/openverse` and `/api/media/search` now return `degraded: true`, `cooldownRemainingSec`, and a clear French error message without fabricating media or licenses.
   - Added `fetchMediaFromOpenverseWithStatus()` in `src/services/mediaService.ts` (preserving `fetchMediaFromOpenverse()` compatibility) and updated `ReplaceMedia.tsx` to display a `"mode dégradé"` provider tag plus `[data-testid="openverse-degraded-alert"]` explaining that Wikimedia Commons, NASA, local assets, approval, and export remain available.

4. **Cycle 7 — Production Hardening Suite & Windows Script Probe Fix (`C7-P1-TEST`)**
   - Added `src/lib/cycle7ProductionHardening.test.ts` (`4/4` pass), bringing the full unit suite to **`395/395` pass (`75` suites, `0` skipped)**.
   - Updated `scripts/validate-windows.ps1` so `$ffprobeCmd` honors `FFPROBE_PATH` and `FFMPEG_PATH` directories instead of assuming bare `ffprobe` is on `PATH`.

5. **Cycle 6 — Factual Traceability Wired into Approval Gates & Editorial UI (`C6-P0-FACT`)**
   - `src/lib/factualTraceability.ts`: upgraded naive regex claim splitting to `splitClaimsFrench` (reusing `splitFrenchSentences` so `art. 49.3`, `15 janv. 2026`, `M. Jean-Baptiste`, `U.S.A.` never split mid-claim); added `hasExplicitSceneAttribution` so story-level `"src-primary"` fallbacks no longer hide unattributed scenes; added `missingAttributionSceneIndices` and explicit missing-field flagging (`"explicitSceneAttribution"` / `"sceneAttribution"`).
   - `src/lib/editorialGate.ts`: invokes `evaluateStoryFactualTraceabilityGate(tab)` in `evaluateStoryReadiness`, exposes `hasFactualBlocker`, `factualBlockingReasons`, `factualWarnings`, and `factualEpistemicCounts`, enforces `!hasFactualBlocker` in `isReadyForExport` and `deriveEditionEditorialStatus`, and propagates blockers in `evaluateEditionGate`.
   - `src/lib/exportBlockers.ts`: added `"factual_unverified"` blocker kind emitting blocking items (`"Vérifier les faits"`) and non-blocking warning notes.
   - `src/components/EditPage/EditorialWorkspace.tsx`: enforces `factualBlocksApproval` on approval button/handler/modal alert, adds toolbar badge (`data-testid="factual-traceability-badge"`), and renders full **Traçabilité factuelle (5 catégories épistémiques)** panel (`data-testid="factual-traceability-panel"`) with per-category counts (`data-testid="epistemic-count-*"`), blockers, warnings, and per-scene source/number/date grounding.

6. **Cycle 6 — 10-Field Media Provenance Wired into Editor UI (`C6-P0-MEDIA`)**
   - `src/lib/editorialVisualControl.ts`: populated `MediaProvenanceSummary.tenFieldRecord` via `auditMediaAssetProvenance` for both `map` and non-`map` assets (clearing previously unused imports).
   - `src/components/EditPage/SegmentVisualIntelligencePanel.tsx`: displays all 10 numbered provenance fields in Section 3 (`Descriptions`) with explicit missing/unknown license styling and export-block tag.
   - `src/components/EditPage/ReplaceMedia.tsx`: displays all 10 numbered fields inside the rights & provenance card (`data-testid="media-ten-field-provenance"`) with red warning styling for missing/unknown licenses.

7. **Cycle 6 — Expanded Automated & Browser E2E Verification (`C6-P1-TEST`)**
   - `src/lib/cycle6EditorialWorkflow.test.ts`: `8/8` passing tests (full epistemic taxonomy, French abbreviation splitting & attribution, 10-field provenance + `tenFieldRecord`, replacement non-inheritance, `editorialGate`/`exportBlockers` integration, JSON persistence & post-edit invalidation, pre-Cycle-5 backward compatibility, and all 6 synthetic dataset scenarios + monotonic SRT/VTT + 10x 30-scene perf check).
   - Baseline upgraded to **`395/395` pass (`75` suites, `0` skipped)** and **`23/23` E2E pass** in Cycle 7.

4. **Editorial Factual Traceability & 5 Epistemic Categories (`C5-P0-FACT` — Cycle 5)**
   - `src/lib/factualTraceability.ts` audits all 9 provenance fields per story and per scene (`originalSourceUrl`, `publisher`, `articleTitle`, `publishedAt`, `extractedAt`, `relevantSourceText`, `claimsUsed`, `numericalValues`, `dates`) plus scene attribution (`sourceIds`, `sourceFactIds`).
   - Enforces explicit 5-way epistemic distinction (`explicit_source_fact`, `source_derived_summary`, `editorial_interpretation`, `generated_or_inferred`, `unverified`) without promoting `hypothesis`/`correlation` or ungrounded figures/dates to confirmed facts.
   - `src/lib/articleGenerator.ts` aligns `sourceMetadata.extractedAt === sourceArticle.importedAt`, propagates `sourceIds` across `TOP_5_24H`, `ONE_MINUTE_BRIEF`, `LE_JOUR_EN_CLAIR`, `STANDARD`, and combined research flows, and preserves `sourceUrl`/`canonicalPublisher` in `generateScriptFromCombinedResearch`.

5. **Openverse License Bug Fix & 10-Field Media Provenance Audit (`C5-P0-MEDIA` — Cycle 5)**
   - Fixed `server/handlers/mediaHandler.ts` so Openverse results missing `license` emit `license: 'Unknown'`, empty `licenseUrl`, `editorialUseAllowed: false`, and `'Licence non renseignée'` attribution instead of fabricating `'CC BY'`; guarded Entity Vault fallback similarly.
   - Added `src/lib/mediaProvenance.ts` auditing all 10 required fields (`originalUrl`, `sourcePlatform`, `creator`, `license`, `attributionRequirements`, `retrievedAt`, `originalFilename`, `localAssetLocation`, `mediaType`, `editorialUsage`) across Wikimedia, Openverse, NASA, Entity Vault, AI reconstructions, and replacements (`auditMediaReplacementTransition`) while enforcing P0-A export blocks.

6. **Entity Vault Provenance & SVG Security Framework (`C5-P1-VAULT` / `R-10B` Framework — Cycle 5)**
   - Added `src/lib/entityVaultProvenance.ts`: Zod schemas for verified records and reuse conditions, `validateEntityVaultSvgSecurity()` (blocking `<script>`, `on*=`, `javascript:`, `<foreignObject>`, `<iframe>/<embed>/<object>`, and external `http(s)` href/CSS URLs), and `UNVERIFIED_ENTITY_CANDIDATES` staging registry with `assertCandidateEligibleForVaultIntegration()`.
   - Re-verified all `8/8` existing SVG assets and `public/assets/entities/manifest.json` (`100%` pass).

7. **French Narration, Abbreviations & Subtitle Hardening (`C5-P1-FR` — Cycle 5)**
   - Updated `src/lib/frenchSentenceUtils.ts` (`splitFrenchSentences` and `endsWithDanglingFrenchWord`) to protect abbreviated French months (`janv.`–`déc.`), legal citations (`art. 49.3`, `al.`), editorial abbreviations (`approx.`, `hab.`, `éd.`), and multi-dot acronyms (`U.S.A.`).
   - Verified inline `[phonetic]` parsing, TTS word alignment, duration rescaling (`rescaleSegmentAudioAlignment`), `-14.0 LUFS` audio normalization, and monotonic `.srt`/`.vtt` cue serialization.

8. **Reusable French Production Dataset & Cycle 5 Acceptance Suite (`C5-P2-DATA` — Cycle 5)**
   - Added synthetic French production dataset `src/lib/cycle5EditorialDataset.fixture.ts` spanning all 6 categories (`france`, `economie`, `international`, `technologie`, `societe`, `europe`), short/long scripts, `9:16` & `16:9` targets, complete vs incomplete provenance, and tricky French narration.
   - Added `src/lib/cycle5EditorialPipeline.test.ts` (`6/6` subtests pass); baseline verified through Cycle 6 at `391/391` (`74` suites).

9. **Cycle 1–4 Baseline Features (Re-Verified in Cycle 6)**
   - `P0-TEST` clean HTTP/Kokoro test teardown (`391/391`); `P1-LINT` (`0` errors, `54` warnings); `P1-SEC` bounded uploads/HMAC/SSRF guards; `P1-OPS` port validation & graceful `SIGTERM`/`SIGINT`; `R-12` leaf `mp3ExportHandler.ts`; `P2-PERF` measured transcode & slot throttling; `R-02` `JSDOM`; `R-03` sandbox-safe memory auth (`Auth A–H`); `R-04` Chromium E2E (`20 passed, 2 skipped, 0 failed`); `R-05` acyclic media domain rules; `R-06` ECB Data Portal integration; `R-08`/`R-08B` `EditConfig` & interactive map; `R-09` 17-provider `/api/ready` (`dvids.implemented: false`); `R-10C` real FFmpeg MP3 & MP4 exports (`-14.0 LUFS`, `0` `/tmp/ainews-*` leaks).
