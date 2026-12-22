# DEVELOPMENT_REPORT.md — AI News Studio (`videofy-news-studio`)

**Date:** 2026-12-22  
**Environment:** Linux `4.19.0-gvisor` x64 · Node.js `v22.24.0` · Bun `1.4.5` · FFmpeg `4.4.2` (`libmp3lame`, `libx264`, `aac`, `sidechaincompress`, `loudnorm`, `ebur128`)

## Roadmap Status Matrix (`R-01` → `R-12`)

| ID | Task | Status | Evidence / Notes |
|---|---|---|---|
| **R-01** | Windows host verification (`Node v25.4.0`, `FFmpeg 8.1.1`, `.cmd`/`.bat`) | **BLOCKED** | Container is Linux only; `D:\AI-News-Studio\videofy_minimal` inaccessible. Code-level Windows fixes remain preserved in `transcodeHandler.ts`, `ttsHandler.ts`, `scripts/start-dev.js`, and `lotABaselineConfig.test.ts`. |
| **R-02** | Resolve dependency advisories (`parse5`, `css-what`) | **COMPLETED AND VERIFIED** | Migrated `server/handlers/newsHandler.ts` and `server/handlers/scrapingHandler.ts` from `cheerio` to `JSDOM` (already in `package.json`, patched `parse5@8.1.1`), removed `cheerio` via `bun remove cheerio`. `bun audit` → **`No vulnerabilities found (checked 350 packages)`**. |
| **R-03** | Complete browser authentication (`STUDIO_ACCESS_TOKEN`) | **COMPLETED AND VERIFIED** | Added centralized in-memory Bearer token client (`src/lib/studioApiClient.ts`), `StudioAuthModal` (`src/components/Auth/StudioAuthModal.tsx`), `window.fetch` same-origin `/api/*` interceptor in `src/main.tsx`, and modal mount in `src/App.tsx`. Verified zero `localStorage`/`sessionStorage`/`IndexedDB` usage, `401` detection, verification via `/api/tts/voices`, header attachment, and logout/clear. |
| **R-04** | Playwright E2E testing | **BLOCKED** | Chromium/Chrome is not installed in this container (`which chromium chromium-browser google-chrome` empty). Needs CI/host with browser binaries to execute real browser E2E. |
| **R-05** | Eliminate runtime circular dependency `mediaIntelligence.ts` ↔ `visualRanker.ts` | **COMPLETED AND VERIFIED** | Extracted pure domain rules into `src/lib/mediaDomainRules.ts`; re-exported `isBlockedCommercialAutoDomain` from `visualRanker.ts`. Verified **`RUNTIME_CYCLES: 0 []`**. |
| **R-06** | Integrate ECB financial data (`financeService.ts`) | **COMPLETED AND VERIFIED** | Updated `PLANNED_EXTERNAL_RANKER_PROVIDERS.ecb.implemented = true`, wired `fetchEcbSeriesClient`, `buildEcbD3ChartScene`, and `buildEcbBigNumberScene` directly into `src/components/EditPage/SceneConfigPanel.tsx` alongside GDELT. Updated `prodReadinessPatch1.test.ts:230`. |
| **R-07** | Repair tooling & documentation | **PARTIALLY COMPLETED** | Updated `README.md` (offline map, WAV/MP3 export, Edge TTS / Kokoro-82M) and `scripts/check-environment.js` (replaced stale Piper TTS check). `eslint.config.js` (6 missing packages) and `Dockerfile` lockfile pinning (no `docker build` in container) remain documented in `REMAINING_ISSUES.md`. |
| **R-08** | Complete visual configuration editor (`EditConfig.tsx`) | **COMPLETED AND VERIFIED** | Added structured AntD controls for branding colors (with safe fallback initialization so zero inputs are dead), `channelLogoUrl`, background music volume slider, `segment_pause`, `sync_silence`, and export defaults (including WAV/MP3), while retaining raw JSON editing and approval revalidation. |
| **R-08B** | Complete interactive map editing (`MapComponent.tsx`, `EditMap.tsx`) | **COMPLETED AND VERIFIED** | Added pointer click-to-place & drag-to-reposition on the offline D3 Mercator canvas using exact `OfflineMapScene` projection math (`geoMercator().invert`), quick institutional city presets (Paris, Bruxelles, Strasbourg, Francfort, Washington), and live coordinate updates. |
| **R-09** | Complete `/api/ready` provider reporting | **COMPLETED AND VERIFIED** | Extended `server/handlers/healthHandler.ts` with `providerStatuses` covering all 17 providers (`freeNewsApi`, `worldNews`, `mediastack`, `youtube`, `pexels`, `unsplash`, `pixabay`, `europeana`, `nasa`, `openverse`, `wikimedia`, `ecb`, `dvids`, `aiImage`, `ollama`, `edgeTts`, `kokoro`), distinguishing `disabled` / `not_tested` / `available` / `unavailable`. Fixed partial-credential bug for Cloudflare/Azure MAI. |
| **R-10** | Implement DVIDS connector | **BLOCKED** | No `DVIDS_API_KEY` or live access available; existing contract test `lotFUiAndFilterTruthfulness.test.ts:41` explicitly requires `dvids.implemented === false`. |
| **R-10B** | Expand institutional Entity Vault | **NOT STARTED** | Existing `8` verified SVG entries in `public/assets/entities/manifest.json` preserved intact; sourcing new verified institutional SVGs requires provenance review. |
| **R-10C** | Implement MP3 audio export | **COMPLETED AND VERIFIED** | Added `POST /api/transcode/audio-mp3` in `server/handlers/transcodeHandler.ts` (auth, rate limit, `50 MB` bound, RIFF/WAVE magic check, `libmp3lame` `192 kbps` `48 kHz` stereo, `loudnorm -14 LUFS` + finite-safe fallback, guaranteed temp cleanup). Wired `"Piste audio MP3"` and `"draft-audio-mp3"` in `DownloadModal.tsx`. Verified end-to-end with **real FFmpeg + `ffprobe`**. |
| **R-11** | Integrate disconnected rendering features (`animeMotionBridge`, wipes, `reporterVideos`, legacy ComfyUI) | **PARTIALLY COMPLETED** | Audited and preserved safely without breaking `P0-C` deterministic render parity. Ambiguous product behaviors (`reporterVideos`, `.webm` wipes, live `animejs` presets) documented in `REMAINING_ISSUES.md` pending product decision. |
| **R-12** | Architecture & maintainability improvements | **PARTIALLY COMPLETED** | Removed `cheerio` (eliminating double-HTML parsing on scraped pages) and extracted `mediaDomainRules.ts`. Full decomposition of 5k-LOC handlers intentionally deferred to avoid unverified regression risk without browser E2E. |

## Files Created
- `src/lib/studioApiClient.ts`
- `src/components/Auth/StudioAuthModal.tsx`
- `src/lib/mediaDomainRules.ts`
- `src/lib/masterDevUpgrades.test.ts`
- `DEVELOPMENT_REPORT.md`, `COMPLETED_FEATURES.md`, `REMAINING_ISSUES.md`, `TEST_RESULTS.md`, `UPDATED_ARCHITECTURE.md`

## Files Modified
- `package.json`, `bun.lock` (removed `cheerio`)
- `server/handlers/newsHandler.ts` (migrated `cheerio` → `JSDOM`)
- `server/handlers/scrapingHandler.ts` (migrated `cheerio` → `JSDOM`)
- `server/handlers/healthHandler.ts` (expanded `/api/ready` `providerStatuses` + complete credential-pair check)
- `server/handlers/transcodeHandler.ts` (added `POST /api/transcode/audio-mp3`)
- `src/main.tsx` (installed same-origin `/api/*` auth fetch interceptor)
- `src/App.tsx` (mounted `StudioAuthModal`)
- `src/lib/mediaIntelligence.ts` (imported from `mediaDomainRules.ts`)
- `src/lib/visualRanker.ts` (re-exported `isBlockedCommercialAutoDomain`, marked `ecb.implemented = true`)
- `src/components/EditPage/SceneConfigPanel.tsx` (integrated ECB Data Portal UI)
- `src/components/EditPage/Preview/DownloadModal.tsx` (added `"Piste audio MP3"` and `"draft-audio-mp3"`)
- `src/components/EditPage/EditConfig.tsx` (added structured branding/audio/timing/export panels)
- `src/components/Map/MapComponent.tsx` (interactive D3 Mercator click/drag)
- `src/components/EditPage/EditMap.tsx` (wired interactive map + city presets)
- `scripts/check-environment.js` (replaced stale Piper TTS check with Edge TTS / Kokoro-82M)
- `README.md` (updated map, WAV/MP3 export, and Edge TTS / Kokoro-82M docs)
- `src/lib/lotFUiAndFilterTruthfulness.test.ts` (updated Test 2 for real MP3 export)
- `src/lib/prodReadinessPatch1.test.ts` (updated Test 5 for `ecb.implemented === true`)

## Dependency Changes
- **Removed:** `cheerio` (`^1.2.0`) via `bun remove cheerio`.
- **Added:** None.
- **Audit result:** `0` vulnerabilities (`bun audit`: checked `350` packages).
