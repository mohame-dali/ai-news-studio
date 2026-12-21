# P1 Implementation Report — Persistence, Custom Audio, Extracted Facts & Standalone Production Server

## 1. Executive Summary
Milestone **P1** has been implemented on top of the completed **P0-A** (unified media-rights gate & branding separation), **P0-B** (persistent actual TTS `audioDuration` synchronization & `.wav` timeline export), and **P0-C** (shared `RenderSpec` / `TimelineSpec`, deterministic `renderFrameAtTime`, and ANFS frame-sequence `/api/transcode` muxing) releases. All P0-A, P0-B, P0-C, and Phase 1–2 single-story/multi-story editorial workflows remain preserved.

No new npm dependencies were added, no Git commands were executed, and out-of-scope P2/P3 providers (Pixabay, Unsplash, Europeana, expanded World News API, Mediastack, GDELT, Kokoro, ComfyUI) were left untouched.

---

## 2. Implemented P1 Deliverables

### 2.1 Standalone Production Node Server & Shared API Router
- **`server/env.ts`**: Loads `.env.local` and `.env` at startup without overwriting already-set process environment variables (`loadEnvFiles`).
- **`server/handlers/*` & `server/apiRouter.ts`**: Extracted all `/api/*` HTTP handlers out of Vite-only plugins into a shared Node `IncomingMessage` / `ServerResponse` router:
  - `/api/media/*` (`server/handlers/mediaHandler.ts`)
  - `/api/ollama/*` (`server/handlers/ollamaProxyHandler.ts`)
  - `/api/tts*` (`server/handlers/ttsHandler.ts`)
  - `/api/transcode` (`server/handlers/transcodeHandler.ts`)
  - `/api/news/*` and `/api/scrape` (`server/handlers/scrapingHandler.ts`)
- **`server.ts` & `package.json`**: Added standalone production server (`createAppServer`, `"start": "node server.ts"` running natively on Node v22 TypeScript without extra loaders) serving built `dist/` static assets, immutable `/assets/*` caching, SPA fallback to `dist/index.html`, JSON `404` for unknown `/api/*` endpoints, and security protections.
- **`plugins/vite*.ts`**: Refactored all 5 Vite dev plugins into thin Connect middleware wrappers delegating directly to the shared `server/handlers/*` modules so dev and production share one backend behavior.

### 2.2 IndexedDB Persistence, Legacy Migration & JSON Project Backups
- **`src/lib/indexedDbStorage.ts`**: Native browser IndexedDB persistence layer managing 5 object stores (`generations`, `projects`, `audioBlobs`, `mediaCache` with 24h TTL, and `rightsAudits`), JSON backup serialization/validation, and memory fallback for headless Node testing.
- **`src/lib/storage.ts`**:
  - Migrates legacy `localStorage` (`videofy_generations`, `videofy_projects`) transparently into IndexedDB on startup via `hydrateStorageFromIndexedDb()`.
  - Prevents `QuotaExceededError` crashes during saves by treating IndexedDB as primary storage while keeping `localStorage` as a safe compatibility mirror.
  - Exposes `loadGenerationAsync`, `exportGenerationBackup`, and `importGenerationBackupJson`.
- **Startup & Auto-Save**:
  - `src/App.tsx` and `src/components/StartPage/StartPage.tsx` hydrate from IndexedDB on mount.
  - `src/components/EditPage/EditPage.tsx` loads via `loadGenerationAsync` fallback, saves edits with a 500ms debounce (flushed on unmount/`beforeunload`, immediate flush on approval/status transitions), and adds **Sauvegarde JSON** / **Importer JSON** project backup controls.
- **24h Media Search Cache & Rights Audits**:
  - `src/services/mediaService.ts` caches Wikimedia Commons and Openverse query results in IndexedDB `mediaCache` for 24 hours.
  - `src/components/EditPage/Segment.tsx` persists certification audit records to IndexedDB `rightsAudits` (`saveRightsAuditRecord`).

### 2.3 AudioRecorder Blob Persistence & `tab.customAudio` / `segment.customAudio` Voiceovers
- **`src/components/AudioRecorder/AudioRecorder.tsx`**:
  - Measures real recorded duration in seconds (Web Audio `decodeAudioData` -> `<audio>` metadata -> stopwatch fallback), replacing legacy byte-size KB estimation.
  - Persists actual recording `Blob` records in IndexedDB `audioBlobs` keyed by `id`, hydrates fresh `URL.createObjectURL(blob)` on load, and revokes owned object URLs on clear/replace/unmount.
- **Custom Voiceover Overrides Across Timeline, Preview & Export**:
  - Added `customAudioSchema` (`id`, `src`, `duration`, `mimeType`) on both `Tab` (`tab.customAudio`) and `SegmentType` (`segment.customAudio`), with Segment-level voiceover priority over Tab-level voiceover and Tab-level proportional allocation across uncovered segments (`EditorialWorkspace.tsx`, `Segment.tsx`, `PreviewOutput.tsx`, `manuscriptProcessor.ts`, `renderSpec.ts`).
  - Updated `src/services/ttsService.ts`, `src/components/Player/VideofyPlayer.tsx`, and `src/services/videoExportRecorder.ts` so recorded voiceovers load their Blobs from IndexedDB, drive timeline durations and cue offsets cleanly (without mid-tab track restarts on continuous tab voiceovers), generate `.wav` exports and MP4 exports directly, and bypass `/api/tts` calls for overridden segments/tabs.

### 2.4 Persistent Extracted `facts[]` on `Tab.sourceMetadata`
- **`src/types/index.ts`**: Added `extractedFactSchema` (supporting both Ollama `when`/`number` and normalized `date`/`numbers` fields) and `tabSourceMetadataSchema` on `Tab` (`sourceMetadata`).
- **`src/lib/articleGenerator.ts`, `src/lib/editionBuilder.ts`, `src/components/StartPage/StartPage.tsx`, `src/components/EditPage/AddFetchedArticle.tsx`**: Persist extracted `facts`, `extractedAt`, `sourceTitle`, and `sourceUrl` onto every created or added story `Tab`.
- **`src/lib/editorialVerifier.ts` & `src/components/EditPage/EditPage.tsx`**: `verifyScriptAgainstSource` now corroborates script facts/numbers/dates against persisted `tab.sourceMetadata.facts` in addition to the raw source article text.
- **`src/lib/tiktokMetadata.ts` & `src/components/EditPage/Preview/DownloadModal.tsx`**: Extracted pure helper `resolveTikTokMetadataFacts` preferring persisted `tab.sourceMetadata.facts` with automatic fallback to script segment sentences for older saved projects.

---

## 3. Security & Isolation Safeguards Implemented
1. **Server-Side API Key & `.env` Isolation**: `WORLD_NEWS_API_KEY` and backend proxy configuration are loaded strictly in server-side `process.env` via `server/env.ts` inside Node `server.ts` / Vite middleware; secrets are never bundled into `dist/` or exposed to the browser.
2. **Static Serving Path-Traversal & Symlink Confinement**: `server.ts` checks raw URL path segments pre-normalization (blocking encoded dot-segment traversal such as `/%2e%2e/` with HTTP `403`, null bytes/backslashes with `400`), resolves against `dist/`, verifies `fs.realpathSync` confinement against symlink escapes, and attaches `X-Content-Type-Options: nosniff` on every response.
3. **SSRF, URL & Temp-Workspace Protections Preserved**: Backend scraping/media/TTS/transcode handlers continue to validate HTTP(S) protocols/private network targets, enforce frame-sequence header bounds, isolate temporary mux directories, and keep unknown `/api/*` paths returning JSON `404` instead of leaking HTML SPA fallbacks.

---

## 4. Verification Summary
Note: `vitest` is not installed in `package.json`; all test suites use Node's built-in `node:test` runner and were executed via Node v22 + `jiti` (with `"@/"` mapped to `src/`).

- **TypeScript Lint (`npm run lint`)**: Passed (`tsc --noEmit`, exit code `0`).
- **Automated Test Suites (`p0aMediaRightsAndBranding.test.ts`, `p0bAudioDurationSync.test.ts`, `p0cRenderParity.test.ts`, `p1PersistenceAndAudio.test.ts`)**:
  - **4 suites / 25 tests passed, 0 failed** (`p0a`, `p0b`, `p0c`, and `p1` covering IndexedDB migration, `QuotaExceededError` safety, `AudioRecorder` Blobs, 24h `mediaCache`, `rightsAudits`, JSON backup round-trip, `sourceMetadata.facts` persistence + verifier + TikTok metadata, `tab.customAudio`/`segment.customAudio` priority + zero Edge-TTS calls + `.wav` export, and standalone `server.ts` HTTP/SPA/path-traversal checks).
- **Production Build (`npm run build`)**: Passed (`tsc && vite build`, exit code `0`, `dist/` generated cleanly).
- **Standalone Production CLI Smoke Check (`PORT=3199 HOST=127.0.0.1 node server.ts`)**:
  - `GET /api/tts/health` -> `200` (`{ status: 'ok', provider: 'msedge-tts', ... }`)
  - `GET /api/news/worldnews-quota` -> `200`
  - `GET /` -> `200` (`text/html; charset=utf-8`, serves `dist/index.html`)
  - `GET /%2e%2e/package.json` -> `403`
