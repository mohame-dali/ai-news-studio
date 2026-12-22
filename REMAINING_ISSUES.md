# REMAINING_ISSUES.md — AI News Studio (`videofy-news-studio`)

Exact status and blocker analysis for every open item:

1. **`R-01` — Windows Host Re-Verification — `BLOCKED`**
   - `D:\AI-News-Studio\videofy_minimal` (`Node v25.4.0`, `FFmpeg 8.1.1`, `.cmd`/`.bat` Kokoro wrapper) cannot run in this Linux container.
   - Next step on Windows: run `npx tsx --test src/lib/*.test.ts` and `npm run smoke`.
2. **`R-07` (partial) — ESLint (`typescript-eslint`) & `docker build` — `PARTIALLY COMPLETED`**
   - **`eslint.config.js`:** Cannot run with `typescript@7.0.2` (`tsgo`) because `node_modules/typescript` exposes only `version` and `versionMajorMinor` (no JS AST compiler API) and `typescript-eslint@8.77.0` caps `typescript < 6.1.0`. Replaced practical static linting with **`oxlint`** (`.oxlintrc.json`, `npm run lint:oxlint`: `0 errors`, `88 warnings` across `188 files`).
   - **`Dockerfile`:** Updated Stage 1 to `oven/bun:1.4.5-slim` + `bun.lock` + `bun install --frozen-lockfile`. Cannot execute `docker build` because Docker is not installed in this container.
3. **`R-10` — DVIDS Live Connector — `BLOCKED`**
   - Existing implementation is intentional ranking slot + attribution/disclaimer + disabled UI badge + contract test enforcing `dvids.implemented === false`.
   - Missing: `DVIDS_API_KEY`, server connector route, host allowlist (`api.dvidshub.net` / `dvidshub.net`), live verification.
4. **`R-10B` — Institutional Entity Vault Expansion — `NOT STARTED`**
   - All `8` existing SVGs in `public/assets/entities/manifest.json` pass XML/security checks (`1200x800`, zero `<script>`/`onload=`).
   - Additional French/European institutions (e.g., Sénat, Cour européenne de justice, Conseil constitutionnel, Bercy, Quai d'Orsay) require verified source provenance & licenses before adding.
5. **`R-11` — Disconnected Rendering Features — `PARTIALLY COMPLETED`**
   - `src/scenes/animeMotionBridge.ts`: Tested (`autoplay: false`, zero `Math.random()`), used only in `/ui-lab` → **Retain as experimental**.
   - `public/intro_outro_wipes/*.webm` (+ `wipes/wipe-*.webm`): Listed as sample assets in `EditConfig.tsx`, unused by renderer/FFmpeg → **Retain pending product decision** (FFmpeg concat vs archive; avoid live `.webm` in frame-by-frame canvas seek).
   - `player.reporterVideos`: Part of Zod schema & `scriptFingerprint.ts:449` → **Retain for project/fingerprint compatibility**.
   - `POST /api/media/comfyui/generate`: Auth/rate-limited alias of `/api/media/ai-generate` (`provider: "comfyui"`), covered by tests → **Retain for backwards compatibility**.
6. **`R-12` — Oversized Modules — `PARTIALLY COMPLETED`**
   - Exact LOC: `mediaHandler.ts` (`5,610`), `articleGenerator.ts` (`4,633`), `editorialIntelligence.ts` (`4,081`), `scrapingHandler.ts` (`3,117`), `transcodeHandler.ts` (`2,862`) — `20,303 LOC` total. Defer large splits until dedicated modularization sprints with full Playwright visual diffs.
7. **Python API Suite (`tests/*.py`) — `BLOCKED`**
   - Container Python `3.11.2` lacks `pip`, `pytest`, `fastapi`, `pydantic`, `httpx`, `uvicorn`, and `yaml`. Cannot run `tests/*.py` here.
8. **External Live Services & Minor UI Warnings — `IMPLEMENTED BUT NOT VERIFIED`**
   - Live Ollama, Kokoro-82M, Edge TTS outbound synthesis, FreeNewsApi, WorldNews, Mediastack, YouTube, Unsplash, Pixabay, Pexels, Europeana, and AI image providers require live hosts/credentials.
   - `4` minor AntD v6/React console warnings remain during the Playwright E2E walkthrough (e.g., `useForm is not connected to any Form element`).
9. **Node 22 Parallel Test Flake Note**
   - `src/lib/p3ContextLocalEnginesAndRetention.test.ts` experienced `4` `cancelled` tests (`Promise resolution is still pending`) once during parallel full-suite execution (`365 pass, 0 fail, 4 cancelled`), then passed **`5/5`** immediately when re-run in isolation (`0 fail, 0 cancelled`).
