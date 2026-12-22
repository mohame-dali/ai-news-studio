# UPDATED_ARCHITECTURE.md — AI News Studio (`videofy-news-studio`)

## Key Architectural Changes in This Cycle

1. **Authentication Layer (`src/lib/studioApiClient.ts` + `src/components/Auth/StudioAuthModal.tsx`)**
   - `src/main.tsx` installs an idempotent same-origin `/api/*` `fetch` interceptor before mounting React.
   - Tokens live exclusively in module JS memory (never `localStorage`, `sessionStorage`, `IndexedDB`, URLs, or logs).
   - `StudioAuthModal` mounts inside `<AntdApp>` (`src/App.tsx`), opens automatically on any HTTP `401` from `/api/*`, verifies candidate tokens against `GET /api/tts/voices`, and exposes a floating session pill to replace or clear the token.

2. **Acyclic Media Rules (`src/lib/mediaDomainRules.ts`)**
   - `mediaIntelligence.ts` → `mediaDomainRules.ts` (leaf)
   - `visualRanker.ts` → `mediaIntelligence.ts` + `mediaDomainRules.ts` (re-exports `isBlockedCommercialAutoDomain`)
   - Runtime circular dependencies: **`0`**.

3. **HTML Parsing Consolidation (`server/handlers/newsHandler.ts`, `server/handlers/scrapingHandler.ts`)**
   - Unified on `JSDOM` (`parse5@8.1.1`) across scraping, Readability cleanup, and RSS HTML stripping; `cheerio` removed (`0` audit advisories).

4. **ECB Macro Integration (`src/components/EditPage/SceneConfigPanel.tsx` → `src/services/financeService.ts` → `GET /api/finance/ecb`)**
   - Parallels the existing GDELT panel directly inside `SceneConfigPanel.tsx`.
   - Builds deterministic `d3-chart` and `big-number` scene specs with `PUBLIC_DATA` provenance and ECB attribution.

5. **Audio Export Pipeline (`DownloadModal.tsx` → `POST /api/transcode/audio-mp3` → FFmpeg `libmp3lame`)**
   - Client synthesizes the synchronized WAV narration (`buildSynchronizedAudioOnlyExport`).
   - WAV export downloads directly; MP3 export posts the RIFF/WAVE payload to `POST /api/transcode/audio-mp3` (auth + rate limit + concurrency slot + `loudnorm -14 LUFS` + finite-safe fallback + guaranteed temp cleanup).

6. **Interactive Offline Vector Map (`EditMap.tsx` ↔ `MapComponent.tsx` ↔ `OfflineMapScene.ts`)**
   - Uses matching D3 Mercator projection math (`d3.geoMercator().invert`) for zero-network click-to-place and drag-to-reposition pin editing.

7. **Readiness Reporting (`server/handlers/healthHandler.ts`)**
   - `GET /api/ready` preserves legacy top-level booleans and adds structured `checks.providerStatuses` across all 17 providers (`disabled` / `not_tested` / `available` / `unavailable`).
