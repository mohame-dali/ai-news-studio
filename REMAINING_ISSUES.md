# REMAINING_ISSUES.md — AI News Studio (`videofy-news-studio`)

Items requiring external hosts, credentials, browser binaries, or product decisions:

1. **`R-01` — Windows Host Re-Verification (BLOCKED by environment)**
   - Host `D:\AI-News-Studio\videofy_minimal` (`Node v25.4.0`, `FFmpeg 8.1.1`, `.cmd`/`.bat` Kokoro worker wrapper) cannot be executed in this Linux container.
   - Action required on Windows: run `npx tsx --test src/lib/*.test.ts` and `npm run smoke`.
2. **`R-04` — Playwright E2E Browser Automation (BLOCKED by missing browser binaries)**
   - Chromium/Chrome is absent in this container.
   - Action required on CI/workstation: install Playwright + Chromium and execute full start → edit → preview → export E2E flows.
3. **`R-10` — DVIDS Live Connector (BLOCKED by missing credentials & contract test)**
   - No `DVIDS_API_KEY` or live API access is configured; `src/lib/lotFUiAndFilterTruthfulness.test.ts:41` intentionally enforces `PLANNED_EXTERNAL_RANKER_PROVIDERS.dvids.implemented === false`.
4. **`R-10B` — Institutional Entity Vault Expansion (NOT STARTED)**
   - Currently holds `8` verified SVG assets in `public/assets/entities/manifest.json`. Additional French/European institutional assets require verified public-domain/CC licensing and provenance review.
5. **`R-07` (remaining) — `eslint.config.js` & `Dockerfile` Lockfile**
   - `eslint.config.js` references 6 uninstalled ESLint packages; `npm run lint` executes `tsc --noEmit`.
   - `Dockerfile:10–11` runs `npm install` without a `package-lock.json` because `bun.lock` is the canonical lockfile (`docker build` is unavailable in this container to test switching base images safely).
6. **`R-11` — Product Decisions for Disconnected Assets**
   - `src/scenes/animeMotionBridge.ts` (used only in `/ui-lab`), `public/intro_outro_wipes/*.webm`, `player.reporterVideos`, and legacy `POST /api/media/comfyui/generate` remain preserved until product confirms whether to wire them into `renderFrameAtTime.ts` (preserving `P0-C` seek parity) or archive them.
7. **`R-12` — Modularizing Oversized Files**
   - `mediaHandler.ts` (`5,611` LOC), `articleGenerator.ts` (`4,634` LOC), `editorialIntelligence.ts` (`4,082` LOC), `scrapingHandler.ts` (`~3,100` LOC), and `transcodeHandler.ts` (`~2,860` LOC) remain large; incremental splitting is safest after `R-04` browser E2E coverage is active.
8. **External Live Services & Python Tests**
   - `pytest` is not installed (`No module named pytest`) so `tests/*.py` for `api/` remain unverified here.
   - Live Ollama, outbound Edge TTS, Kokoro-82M, FreeNewsApi, WorldNews, Mediastack, YouTube, Unsplash, Pixabay, Pexels, Europeana, and AI image APIs require credentials/hosts.
