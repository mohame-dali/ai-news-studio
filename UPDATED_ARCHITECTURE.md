# UPDATED_ARCHITECTURE.md — AI News Studio (`videofy-news-studio`)

## Current Verified Architecture Summary (Post-Cycle 2)

1. **Authentication & Security Layer (`src/lib/studioApiClient.ts` + `src/components/Auth/StudioAuthModal.tsx` + `server/security.ts`)**
   - Same-origin `/api/*` `fetch` interceptor normalizes URLs via `new URL()` before checking `pathname.startsWith("/api/")` (blocks dot-segment bypasses like `/api/foo/../../other` and cross-origin hosts).
   - Tokens live exclusively in JS/React memory (verified `0` occurrences in `localStorage`, `sessionStorage`, cookies, and URL via Playwright Chromium E2E).
   - Reloading or clicking **Déconnexion** wipes memory immediately; closing the modal never creates retry loops.

2. **Linting & Container Reproducibility (`.oxlintrc.json`, `Dockerfile`)**
   - Because `package.json` uses TypeScript `7.0.2` (`tsgo`, no legacy JS AST API), **`oxlint`** provides real static JS/TS/React linting (`npm run lint:oxlint`: `0 errors`, `88 warnings` across `188 files`). `npm run lint` continues running `tsc --noEmit`.
   - `Dockerfile` Stage 1 uses `oven/bun:1.4.5-slim` with `bun.lock` + `bun install --frozen-lockfile` and copies production dependencies + built `dist/` into `node:22-bookworm-slim`.

3. **Real Playwright Browser E2E Harness (`scripts/e2e-playwright.mjs`)**
   - Runs against live studio (`http://127.0.0.1:3000`) plus an isolated ephemeral `STUDIO_ACCESS_TOKEN` Node server (`npm run test:e2e`).

4. **ECB Macro Panel Parity (`src/components/EditPage/SceneConfigPanel.tsx`)**
   - Visible on default segments (`selectedType === "none"`, matching GDELT) as well as `d3-chart` and `big-number`.

5. **Audio Export & Loudness Pipeline (`POST /api/transcode/audio-mp3`)**
   - Auth + rate limit + concurrency slot + `50 MB` bound + RIFF/WAVE validation + `Cache-Control: no-store` + `libmp3lame` `192 kbps` `48 kHz` stereo + `loudnorm` (`-14.2 LUFS` measured) + finite-safe fallback + guaranteed temp-dir cleanup.

6. **Acyclic Media Rules & HTML Parsing**
   - `mediaDomainRules.ts` leaf keeps `RUNTIME_CYCLES: 0 []`.
   - `JSDOM` (`parse5@8.1.1`) handles all HTML extraction (`cheerio` removed; `0` audit advisories across `370` packages).

7. **R-11 Retention Decisions & R-12 Module Footprint**
   - `animeMotionBridge.ts` (experimental `/ui-lab`), `public/intro_outro_wipes/*.webm` (sample assets), `player.reporterVideos` (fingerprint schema stability), and `POST /api/media/comfyui/generate` (guarded alias) remain preserved intentionally.
   - Five largest modules total `20,303 LOC` (`mediaHandler.ts` `5,610`, `articleGenerator.ts` `4,633`, `editorialIntelligence.ts` `4,081`, `scrapingHandler.ts` `3,117`, `transcodeHandler.ts` `2,862`).
