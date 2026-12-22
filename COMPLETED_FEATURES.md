# COMPLETED_FEATURES.md — AI News Studio (`videofy-news-studio`)

All items with status **`VERIFIED`** / **`COMPLETED`** through Cycle 10 (implemented and verified against the live codebase and test suites):

1. **Cycle 10 — Full Browser-to-Server Certified Production MP4 Pipeline (`9:16` & `16:9`) (`VERIFIED`)**
   - Executed end-to-end inside headless Playwright Chromium (`1366×900`, real IndexedDB 3-story / 6-scene French editorial project with verified 10-field provenance & factual grounding, local PNG visual routes, deterministic `48 kHz` WAV `/api/tts` route, and live backend server at `http://127.0.0.1:3000`):
     - Verified certified formats blocked prior to editorial approval (`Sauvegarder .json` active, `Vertical` radio disabled), unlocked after real browser UI approval across all 3 stories, authorized via live `POST /api/export/authorize` (`200`), rendered via real browser Canvas capture (`renderPreparedSinglePass` emitting binary `application/x-ainews-frame-sequence`: `25,080,193 B` vertical / `32,451,631 B` horizontal), muxed via live `POST /api/transcode`, and downloaded via browser `<a download>`:
       - **Vertical (`1080×1920`):** `1,161,201 B`, `9.000 s` (`270` frames @ `30/1 fps`), `h264 (yuv420p)` + `aac (48000 Hz, stereo)`, integrated loudness **`-14.0 LUFS`**, peak **`-8.6 dBFS`**, `0` decode errors, `0` leaked temp dirs.
       - **Horizontal (`1920×1080`):** `1,316,171 B`, `9.000 s` (`270` frames @ `30/1 fps`), `h264 (yuv420p)` + `aac (48000 Hz, stereo)`, integrated loudness **`-14.0 LUFS`**, peak **`-8.6 dBFS`**, `0` decode errors, `0` leaked temp dirs.
     - Verified non-blank multi-story Canvas rendering across extracted PNG frames (`start` / `mid` / `end` + all 6 scene centers `0.75 s`–`8.25 s`): distinct per-scene RGB colors, inter-frame MAE `53.72`–`72.08`, active bottom caption-band `stdDev` `26.59`–`62.18`, and zero draft watermarks.
     - Fixed a real AntD Form synchronization bug in `src/components/EditPage/EditPage.tsx` (now syncing `seg.texts`, `seg.wordTimings`, and editorial approval metadata back from Zustand `tabs` so re-approval after post-sync audio measurement never loops on stale `texts[0].end`).
     - Added `src/lib/cycle10PipelineAcceptance.test.ts` (`4/4` pass): multi-story narration timeline assembly, scene duration/order recalculation, French abbreviations (`15 janv. 2026`, `art. 49.3`, `M. Dupont`) & `[phonetic]` hint stripping in `.srt`/`.vtt`, post-sync re-approval stability, and server-side `/api/export/authorize` + `/api/transcode` integrity checks (`403`/`409`).

2. **Cycle 9 — Responsive Editor Hardening (`0 px` Overflow Across 7 Viewports) (`VERIFIED`)**
   - Removed the `+110 px` mobile horizontal overflow at `390×844` without global `overflow-hidden` (`EditPage.tsx`, `Segment.tsx`, `EditorialWorkspace.tsx`) and verified `0 px` overflow across `375×812`..`1920×1080` in `EM-1`.

3. **Cycle 8 — Export & Download Modal Viewport Repair & Per-Subject Compaction (`VERIFIED`)**
   - Fixed `.export-download-modal` CSS (`max-height: calc(100dvh - 32px)`, flex-column container, pinned header/footer, single scrollable `.ant-modal-body`) and grouped blockers into 5 compact rows with expandable secondary lock details and editable filename input.

4. **Cycle 7 — Zero-Skip Browser E2E Coverage, Dev Bind Security & Openverse 429 UI (`VERIFIED`)**
   - Fixed `C6-2`/`C6-3` selectors, added `C7-1` Openverse 60s cooldown degraded-mode UI banner (`ReplaceMedia.tsx`), exported `evaluateDevBindExposure()` (`vite.config.ts`), added `"dev:local"`, and fixed `$ffprobeCmd` path resolution in `scripts/validate-windows.ps1`.

5. **Cycle 6 — Live Production Wiring for Factual Traceability & 10-Field Media Provenance (`VERIFIED`)**
   - Wired `evaluateStoryFactualTraceabilityGate()` (`src/lib/factualTraceability.ts`) into `editorialGate.ts`, `exportBlockers.ts`, and `EditorialWorkspace.tsx`, and wired `MediaProvenanceSummary.tenFieldRecord` into `SegmentVisualIntelligencePanel.tsx` and `ReplaceMedia.tsx`.

6. **Cycle 1–5 Baseline Capabilities (`VERIFIED`)**
   - 5-way epistemic taxonomy & French sentence splitting (`frenchSentenceUtils.ts`), 10-field media provenance (`mediaProvenance.ts`), Openverse missing-license protection, Entity Vault Zod/XSS SVG guard (`entityVaultProvenance.ts`), cycle 5 dataset (`cycle5EditorialDataset.fixture.ts`), SSRF/HMAC/rate-limit guards, graceful shutdown, `-14.0 LUFS` FFmpeg muxing, and `Auth A–H` in-memory Bearer token isolation.
