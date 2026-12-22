# COMPLETED_FEATURES.md — AI News Studio (`videofy-news-studio`)

Verified features implemented and upgraded in this development cycle:

1. **Zero-Vulnerability HTML Parsing (`R-02`)**
   - Removed `cheerio` (`parse5@7.3.0` + `css-what@6.2.2` advisories).
   - Replaced all HTML parsing sites in `server/handlers/newsHandler.ts` and `server/handlers/scrapingHandler.ts` with `JSDOM` (`parse5@8.1.1`), eliminating double parsing in `/api/scrape-url`.
2. **In-Memory Bearer Authentication Workflow (`R-03`)**
   - Centralized `studioApiClient.ts` (`studioFetch`, `verifyAndSetStudioAccessToken`, `clearStudioAccessToken`, `installStudioAuthFetchInterceptor`).
   - Attaches `Authorization: Bearer <token>` strictly to same-origin `/api/*` requests when set.
   - Detects HTTP `401`, opens `StudioAuthModal`, allows token entry/replacement/logout, and keeps tokens strictly in React/JS memory.
3. **Acyclic Media Rules Module (`R-05`)**
   - Extracted `BLOCKED_COMMERCIAL_AUTO_DOMAINS` and `isBlockedCommercialAutoDomain` into `src/lib/mediaDomainRules.ts`.
   - Verified `0` runtime circular dependencies across non-test `src/` and `server/`.
4. **ECB Data Portal Integration (`R-06`)**
   - Marked `PLANNED_EXTERNAL_RANKER_PROVIDERS.ecb.implemented = true`.
   - Added live ECB Data Portal selector (`EXR`, `FM`, `ICP` → `d3-chart` or `big-number`) in `SceneConfigPanel.tsx` with official source attribution and graceful degraded-mode warnings.
5. **Structured Visual Configuration Controls (`R-08`)**
   - Added collapsible GUI sections in `EditConfig.tsx` for branding colors (safe fallback defaults), channel logo URL, background music volume slider, `segment_pause`, `sync_silence`, and default export options (`.wav` / `.mp3` / `9:16` / `16:9`), preserving approval revalidation and raw JSON editing.
6. **Interactive Offline Vector Map Editor (`R-08B`)**
   - Implemented click-to-place & pointer-drag marker repositioning on `MapComponent.tsx` using exact D3 Mercator projection inversion matching `OfflineMapScene.ts`.
   - Wired live coordinate updates and quick institutional city presets into `EditMap.tsx`.
7. **Complete `/api/ready` Provider Status Reporting (`R-09`)**
   - Reports all 17 providers with explicit `configured` and `status` (`disabled`, `not_tested`, `available`, `unavailable`).
   - Requires complete credential pairs for Cloudflare and Azure MAI before reporting `aiImageConfigured: true`.
8. **Real FFmpeg MP3 Audio Export (`R-10C`)**
   - Added `POST /api/transcode/audio-mp3` with Bearer auth, per-IP rate limiting, `50 MB` limit, RIFF/WAVE magic validation, `libmp3lame` `192 kbps` `48 kHz` stereo encoding, `loudnorm -14 LUFS` + finite-safe fallback, and guaranteed temp directory cleanup.
   - Wired `"Piste audio MP3"` and `"draft-audio-mp3"` into `DownloadModal.tsx`, preserving WAV export.
9. **Environment Diagnostic & Documentation Hygiene (`R-07`, partial)**
   - Updated `scripts/check-environment.js` from stale Piper TTS check to Edge TTS / Kokoro-82M.
   - Updated `README.md` to accurately reflect offline interactive maps, WAV + MP3 export, and Edge TTS / Kokoro-82M.
