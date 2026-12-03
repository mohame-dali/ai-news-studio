# P2 Implementation Report — Server-Side News & Media Provider Integrations

## 1. Executive Summary
Milestone **P2** has been implemented on top of the completed **P0-A**, **P0-B**, **P0-C**, and **P1** milestones. Five provider API keys (`WORLD_NEWS_API_KEY`, `MEDIASTACK_API_KEY`, `PIXABAY_API_KEY`, `UNSPLASH_ACCESS_KEY`, `EUROPEANA_API_KEY`) are wired strictly inside server-side `process.env` via `server/env.ts` in `server/handlers/*`, while returned news and media items are normalized into the existing editorial, caching, and media-rights gate pipelines.

All P0-A (`evaluateEditionMediaRights`, `rightsAudit`, `/brand-logo.svg`, bottom-left attribution placement), P0-B (`audioDuration`, `effectiveDuration`, synchronized `.wav` export), P0-C (`RenderSpec`, `TimelineSpec`, `renderFrameAtTime`, deterministic frame-sequence export), and P1 (IndexedDB persistence, `AudioRecorder` Blobs, `tab.customAudio` / `segment.customAudio`, `sourceMetadata.facts`, standalone `server.ts`) guarantees remain preserved. Out-of-scope P3 features (GDELT, Kokoro TTS, ComfyUI) were not added, no npm dependencies were added, and no Git commands were run.

---

## 2. Implemented P2 Deliverables

### 2.1 Environment Placeholders & Shared Schemas
- **`.env.example`**: Added placeholders for `WORLD_NEWS_API_KEY`, `MEDIASTACK_API_KEY`, `PIXABAY_API_KEY`, `UNSPLASH_ACCESS_KEY`, and `EUROPEANA_API_KEY` (read solely server-side by `server/env.ts`).
- **`src/types/index.ts`**:
  - Added `mediaProviderIdEnum` (`'openverse' | 'wikimedia' | 'pixabay' | 'unsplash' | 'europeana'`), `MediaProviderId`, `MediaAsset`, and `MediastackQuotaStatus`.
  - Extended `imageSchema`, `videoSchema`, `ClusterArticle`, and `NewsGroupItem` with normalized provider metadata (`provider`, `mediaId`, `localPath`, `sourceUrl`, `editorialUseAllowed`, `sourceType`, `fullText`, `category`).

### 2.2 News Discovery (`World News API` & `Mediastack`) & Article Extraction
- **`server/handlers/scrapingHandler.ts`**:
  - Preserved World News API discovery (`GET /api/news/worldnews`, `GET /api/news/worldnews-quota`) with 45-minute server caching, 1.1s minimum request spacing, quota header tracking, and `licenseValidated: false` on publisher images.
  - Added `/api/scrape` alias alongside `/api/scrape-url` and automatic `/extract-news` fallback when direct scraping hits HTTP `402`/`403`/`451` or extracts `< 200` characters (subject to quota guard `quotaLeft === null || quotaLeft >= 5`).
  - Added manual-only Mediastack integration (`GET /api/news/mediastack`, `GET /api/news/mediastack-quota`) using `access_key`, `languages=fr`, `limit=50`, `sort=published_desc`, 4-hour server caching, and monthly `YYYY-MM` usage persistence (`data/mediastack-usage.json`, limit `100/month`) with key redaction in errors/logs (`sanitizeApiKeyLeak`).
- **`src/lib/editionBuilder.ts`**, **`src/components/StartPage/NewsroomQueue.tsx`**, **`src/components/StartPage/StartPage.tsx`**:
  - World News articles with `fullText.length >= 250` pass directly without redundant `/api/scrape-url` calls; Mediastack selections route through `/api/scrape-url`.
  - Added `"Mediastack"` source filter, quota status badges (`World News` and `Mediastack : X/100 req/mois — données différées • non commercial`), and manual `"Charger Mediastack (1 req)"` trigger (quota checked on mount; `/api/news/mediastack` is never auto-polled).

### 2.3 Unified Normalized Media Providers & Rights Gate
- **`server/handlers/mediaHandler.ts`**:
  - Added `GET /api/media/providers` reporting runtime availability for `openverse`, `wikimedia`, `pixabay`, `unsplash`, and `europeana`.
  - Added normalized endpoints `/api/media/pixabay` (images & videos), `/api/media/unsplash`, `/api/media/unsplash/download` (with strict `https://api.unsplash.com/photos/...` SSRF allowlist), `/api/media/europeana` (mapping Europeana rights URLs via `classifyEuropeanaRights`), `/api/media/openverse`, `/api/media/wikimedia`, and unified `/api/media/search` (concurrent queries interleaved round-robin) with `sanitizeMediaError`.
- **`src/services/mediaService.ts`**:
  - Added unified `MediaAsset` normalization, `getMediaProvidersStatus`, `searchPixabayMedia`, `searchUnsplashMedia`, `trackUnsplashDownload`, `searchEuropeanaMedia`, and `searchUnifiedMedia`, backed by the existing 24-hour IndexedDB `mediaCache`.
- **`src/lib/renderedMedia.ts` & `src/lib/articleGenerator.ts`**:
  - Updated `renderedMedia.ts` to validate `pixabay`, `unsplash`, and `europeana` sources/attributions and reject restrictive rights (`In Copyright`, `Copyright Not Evaluated`, `All Rights Reserved`, `CC-BY-NC`, `CC-BY-ND`, or `editorialUseAllowed === false`).
  - Updated `articleGenerator.ts` (`buildMainMediaFromOpenverse`) to retain `provider`, `mediaId`, `sourceUrl`, and `editorialUseAllowed` while keeping auto-fetched assets uncertified (`licenseValidated: false`) until verified.
- **`src/components/EditPage/ReplaceMedia.tsx`, `EditImage.tsx`, `EditVideo.tsx`**:
  - Added provider selector (`Tous`, `Pixabay`, `Unsplash`, `Europeana`, `Openverse`, `Wikimedia`), media-type filter (`Tous`, `Images`, `Vidéos`), provider status badges, editorial-use warnings, `sourceUrl` links, `trackUnsplashDownload` tracking on selection, `saveRightsAuditRecord` persistence, and metadata preservation (`provider`, `mediaId`, `sourceUrl`, `localPath`, `editorialUseAllowed`).

---

## 3. Security & Isolation Safeguards
1. **Server-Side Secrets Only**: All five keys are accessed strictly via server-side `process.env` in `server/handlers/*`; a bundle check on `dist/assets/*.js` confirmed zero leaked key values or `process.env` bindings.
2. **Error & SSRF Hardening**: Outbound key query parameters are stripped from error messages (`sanitizeApiKeyLeak`, `sanitizeMediaError`), Unsplash download tracking enforces an `https://api.unsplash.com/photos/...` prefix check, and `/api/scrape-url` / `/api/scrape` retain DNS/IP SSRF protections.

---

## 4. Verification Summary
- **Lint & Production Build (`npm run lint && npm run build`)**: Passed (`tsc --noEmit` + `tsc && vite build`, exit code `0`, `dist/` built cleanly).
- **Automated Test Suites (`p0aMediaRightsAndBranding.test.ts`, `p0bAudioDurationSync.test.ts`, `p0cRenderParity.test.ts`, `p1PersistenceAndAudio.test.ts`, `p2ProvidersAndNormalization.test.ts`)**:
  - **5 suites / 29 tests passed, 0 failed** (executed via Node + `jiti` mapping `@/` to `src/`).
- **Standalone Production CLI Smoke Check (`NODE_ENV=production PORT=3199 HOST=127.0.0.1 node server.ts`)**:
  - `GET /api/news/worldnews-quota` -> `200` (`{"configured":false,"quotaUsed":null,"quotaLeft":null,"quotaRequest":null,"exhausted":false,"updatedAt":null}`)
  - `GET /api/news/mediastack-quota` -> `200` (`{"configured":false,"month":"2026-12","requestsUsed":0,"monthlyLimit":100,"requestsRemaining":100,"exhausted":false,"delayedNotice":"données différées • non commercial","updatedAt":null}`)
  - `GET /api/media/providers` -> `200` (`{"success":true,"providers":{"openverse":true,"wikimedia":true,"pixabay":false,"unsplash":false,"europeana":false}}`)
  - `GET /` -> `200` (`dist/index.html`)
