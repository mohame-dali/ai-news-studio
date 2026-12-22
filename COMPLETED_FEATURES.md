# COMPLETED_FEATURES.md — AI News Studio (`videofy-news-studio`)

Verified features marked `COMPLETED AND VERIFIED` across Cycles 1 & 2:

1. **Zero-Vulnerability HTML Parsing (`R-02`)** — `cheerio` removed; `JSDOM` (`parse5@8.1.1`) active across `newsHandler.ts` and `scrapingHandler.ts`. `bun audit`: `0` vulnerabilities (`370` packages checked).
2. **In-Memory Bearer Authentication (`R-03`)** — `studioApiClient.ts` + `StudioAuthModal.tsx` with dot-segment URL normalization (`/api/foo/../../other` blocked), zero browser persistence, cross-origin header stripping, reload wipe, logout wipe, and zero retry loops verified in **real Playwright Chromium**.
3. **Real Playwright Browser E2E Suite (`R-04`)** — `scripts/e2e-playwright.mjs` (`npm run test:e2e`) passing **`17/17` (`0` skipped, `0` failed)** against live studio + isolated `STUDIO_ACCESS_TOKEN` server.
4. **Acyclic Media Rules (`R-05`)** — `src/lib/mediaDomainRules.ts` eliminates `mediaIntelligence.ts` ↔ `visualRanker.ts` cycle (`RUNTIME_CYCLES: 0 []`).
5. **ECB Data Portal Integration (`R-06`)** — `ecb.implemented = true`; `SceneConfigPanel.tsx` exposes ECB panel on default segments (`selectedType === "none"`, matching GDELT) and was verified in real Chromium E2E clicking `Charger BCE` (fixture).
6. **Structured Configuration Editor (`R-08`)** — `EditConfig.tsx` branding colors (safe fallback defaults), logo URL, background music volume, `segment_pause`, `sync_silence`, and export defaults verified in Chromium E2E.
7. **Interactive Offline Vector Map (`R-08B`)** — D3 Mercator click/drag pin repositioning + institutional presets in `MapComponent.tsx` / `EditMap.tsx`.
8. **Complete `/api/ready` Reporting (`R-09`)** — All `17` providers reported with explicit `configured`/`status` and strict credential-pair checks (verified by `npm run smoke` & unit tests).
9. **Real FFmpeg MP3 Audio Export (`R-10C`)** — `POST /api/transcode/audio-mp3` with Bearer auth, rate limiting, `50 MB` cap, RIFF/WAVE magic check, `Cache-Control: no-store`, `libmp3lame` `192 kbps` `48 kHz` stereo, `-14.2 LUFS` measured loudness, clean corrupt-WAV rejection, and guaranteed temp-dir cleanup (verified by unit tests, `ffprobe`, `ebur128`, and Chromium browser fetch).
