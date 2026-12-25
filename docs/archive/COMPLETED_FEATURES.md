# COMPLETED_FEATURES.md — AI News Studio (`videofy-news-studio`)

All items with status **`COMPLETED`** through Cycle 5 (implemented and verified against the live codebase and test suites):

1. **Editorial Factual Traceability & 5 Epistemic Categories (`C5-P0-FACT` — Cycle 5)**
   - `src/lib/factualTraceability.ts` audits all 9 provenance fields per story and per scene (`originalSourceUrl`, `publisher`, `articleTitle`, `publishedAt`, `extractedAt`, `relevantSourceText`, `claimsUsed`, `numericalValues`, `dates`) plus scene attribution (`sourceIds`, `sourceFactIds`).
   - Enforces explicit 5-way epistemic distinction (`explicit_source_fact`, `source_derived_summary`, `editorial_interpretation`, `generated_or_inferred`, `unverified`) without promoting `hypothesis`/`correlation` or ungrounded figures/dates to confirmed facts.
   - `src/lib/articleGenerator.ts` aligns `sourceMetadata.extractedAt === sourceArticle.importedAt`, propagates `sourceIds` across `TOP_5_24H`, `ONE_MINUTE_BRIEF`, `LE_JOUR_EN_CLAIR`, `STANDARD`, and combined research flows, and preserves `sourceUrl`/`canonicalPublisher` in `generateScriptFromCombinedResearch`.

2. **Openverse License Bug Fix & 10-Field Media Provenance Audit (`C5-P0-MEDIA` — Cycle 5)**
   - Fixed `server/handlers/mediaHandler.ts` so Openverse results missing `license` emit `license: 'Unknown'`, empty `licenseUrl`, `editorialUseAllowed: false`, and `'Licence non renseignée'` attribution instead of fabricating `'CC BY'`; guarded Entity Vault fallback similarly.
   - Added `src/lib/mediaProvenance.ts` auditing all 10 required fields (`originalUrl`, `sourcePlatform`, `creator`, `license`, `attributionRequirements`, `retrievedAt`, `originalFilename`, `localAssetLocation`, `mediaType`, `editorialUsage`) across Wikimedia, Openverse, NASA, Entity Vault, AI reconstructions, and replacements (`auditMediaReplacementTransition`) while enforcing P0-A export blocks.

3. **Entity Vault Provenance & SVG Security Framework (`C5-P1-VAULT` / `R-10B` Framework — Cycle 5)**
   - Added `src/lib/entityVaultProvenance.ts`: Zod schemas for verified records and reuse conditions, `validateEntityVaultSvgSecurity()` (blocking `<script>`, `on*=`, `javascript:`, `<foreignObject>`, `<iframe>/<embed>/<object>`, and external `http(s)` href/CSS URLs), and `UNVERIFIED_ENTITY_CANDIDATES` staging registry with `assertCandidateEligibleForVaultIntegration()`.
   - Re-verified all `8/8` existing SVG assets and `public/assets/entities/manifest.json` (`100%` pass).

4. **French Narration, Abbreviations & Subtitle Hardening (`C5-P1-FR` — Cycle 5)**
   - Updated `src/lib/frenchSentenceUtils.ts` (`splitFrenchSentences` and `endsWithDanglingFrenchWord`) to protect abbreviated French months (`janv.`–`déc.`), legal citations (`art. 49.3`, `al.`), editorial abbreviations (`approx.`, `hab.`, `éd.`), and multi-dot acronyms (`U.S.A.`).
   - Verified inline `[phonetic]` parsing, TTS word alignment, duration rescaling (`rescaleSegmentAudioAlignment`), `-14.0 LUFS` audio normalization, and monotonic `.srt`/`.vtt` cue serialization.

5. **Reusable French Production Dataset & Cycle 5 Acceptance Suite (`C5-P2-DATA` — Cycle 5)**
   - Added synthetic French production dataset `src/lib/cycle5EditorialDataset.fixture.ts` spanning all 6 categories (`france`, `economie`, `international`, `technologie`, `societe`, `europe`), short/long scripts, `9:16` & `16:9` targets, complete vs incomplete provenance, and tricky French narration.
   - Added `src/lib/cycle5EditorialPipeline.test.ts` (`6/6` subtests pass); full unit suite upgraded from `377/377` to **`383/383` pass** (`73` suites) with `0` new lint warnings (`54` baseline).

6. **Cycle 1–4 Baseline Features (Re-Verified in Cycle 5)**
   - `P0-TEST` clean HTTP/Kokoro test teardown (`383/383`); `P1-LINT` (`0` errors, `54` warnings); `P1-SEC` bounded uploads/HMAC/SSRF guards; `P1-OPS` port validation & graceful `SIGTERM`/`SIGINT`; `R-12` leaf `mp3ExportHandler.ts`; `P2-PERF` measured transcode & slot throttling; `R-02` `JSDOM`; `R-03` sandbox-safe memory auth (`Auth A–H`); `R-04` `17/17` Chromium E2E; `R-05` acyclic media domain rules; `R-06` ECB Data Portal integration; `R-08`/`R-08B` `EditConfig` & interactive map; `R-09` 17-provider `/api/ready` (`dvids.implemented: false`); `R-10C` real FFmpeg MP3 & `9:16`/`16:9` MP4 exports (`-14.0 LUFS`, `0` `/tmp/ainews-*` leaks).
