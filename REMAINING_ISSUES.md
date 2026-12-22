# REMAINING_ISSUES.md — AI News Studio (`videofy-news-studio`)

Separated into genuine environment/external blockers, pending product decisions (`R-11`), and low-risk deferred maintenance:

## Genuine Environment / External Blockers (`BLOCKED`)
1. **`R-01` — Real Windows Host Execution (`BLOCKED`)**
   - Target environment (`Windows 11`, `Node v25.4.0`, `FFmpeg 8.1.1`) is unavailable in this Linux `4.19.0-gvisor` container (`powershell`/`pwsh`/`cmd.exe` absent).
   - **Prepared Deliverable:** Created `scripts/validate-windows.ps1` (`118` LOC) to execute on Windows: dependency audit, `tsc`, `oxlint`, `npm run build`, `check-environment.js`, full unit suite, `smoke`, real server `/api/health` + `/api/ready`, accented French temp-path FFmpeg verification, optional `RUN_WINDOWS_E2E=1` Playwright run, and clean server teardown.
2. **Docker Image Build (`P1-DOCKER`, `PARTIAL` / `docker build` `BLOCKED`)**
   - Static audit passed: `Dockerfile` builds reproducibly from `bun.lock`, runs as non-root `USER node`, installs `ffmpeg`, excludes `.env`/`.cache`/`projects` via `.dockerignore`, and Stage 2 (`server.ts` + `server/` + `src/`) imports **`0` `devDependencies`**. Stage 2 must continue copying `src/` because `server/` imports shared pure TypeScript helpers from `src/lib/` and `src/types/`.
   - Real `docker build` and container smoke run remain **BLOCKED** (no Docker daemon installed here).
3. **Python FastAPI Legacy Tests (`P1-PY`, `BLOCKED`)**
   - Active Node.js runtime does **not** execute `api/` or `pyproject.toml` (only optional `server/scripts/kokoro_worker.py` via `KOKORO_PYTHON_PATH`).
   - `pyproject.toml` specifies Python `>=3.12,<3.13`; host has Python `3.11.2` without `pip`, `pytest`, or FastAPI dependencies.
4. **`R-10` — DVIDS Live Connector (`BLOCKED`)**
   - No `DVIDS_API_KEY`; contract tests intentionally verify `dvids.implemented === false`.
5. **External Keyed / Local AI Services (`BLOCKED` / unverified live)**
   - Live Ollama, Kokoro-82M, Edge TTS outbound synthesis, FreeNewsApi, WorldNews, Mediastack, YouTube, Unsplash, Pixabay, Pexels, Europeana, and AI image providers require live API keys or local daemon endpoints.

## Pending Product Decisions (`PENDING APPROVAL`)
6. **`R-11` — Legacy & Disconnected Features Decision Table**

| Feature | Location | Current Status | Recommendation | Technical Rationale & Risk |
|---|---|---|---|---|
| `animeMotionBridge.ts` | `src/scenes/animeMotionBridge.ts` | Connected only to `/ui-lab`; `autoplay: false`, `4/4` unit tests pass; unused by `renderFrameAtTime.ts` | **`DEFER`** | Experimental motion bridge works cleanly in `/ui-lab` sandbox with zero `Math.random()`. Integrating into production rendering requires strict `P0-C` seek-time parity enforcement (`DEFER` until editorial roadmap requests animated presets). |
| `intro_outro_wipes/*.webm` | `public/intro_outro_wipes/` (`intro.webm`, `intro-16-9.webm`, `outro.webm`, `wipes/wipe-*.webm`) | Referenced only in `EditConfig.tsx` sample asset selector; unused in active render/export | **`DEFER`** | Real-time frame-by-frame Canvas `<video>` seek on `.webm` wipes introduces decoder lag & frame-parity risk. If product activates branded bumpers, concatenate them server-side in FFmpeg rather than browser frame capture. |
| `player.reporterVideos` | `src/types/index.ts:1487,1777`, `src/lib/scriptFingerprint.ts:449` | Zod schema field + `scriptFingerprint.ts` hash input; no UI or renderer wiring | **`KEEP` (schema) / `DEFER` (feature)** | Removing the field from Zod or `scriptFingerprint.ts` risks invalidating saved project imports and breaking stored script approval fingerprints. Keep passive schema compatibility; defer UI implementation unless picture-in-picture anchors are requested. |
| `POST /api/media/comfyui/generate` | `server/handlers/mediaHandler.ts:3479` | Working auth/rate-limited alias covered by `comfyUiProvider.test.ts` & `p3ContextLocalEnginesAndRetention.test.ts`; active UI calls `/api/media/ai-generate` | **`KEEP`** | Very low maintenance cost as a backwards-compatible alias; removing breaks existing API/test contracts without meaningful simplification benefit. |

## Deferred / Not Started
7. **`R-10B` — Institutional Entity Vault Expansion (`NOT STARTED`)**
   - `8/8` existing SVGs verified valid XML (`1200x800`, zero `<script>`/`onload=`). Expanding requires verified licensed institutional assets.
8. **`R-12` — Remaining Oversized Modules (`PARTIAL`)**
   - `mp3ExportHandler.ts` (`231` LOC) safely extracted from `transcodeHandler.ts` (`2,862` → `2,744` LOC). Remaining large files (`mediaHandler.ts` `5,610`, `articleGenerator.ts` `4,633`, `editorialIntelligence.ts` `4,081`, `scrapingHandler.ts` `3,117`) are retained intact until golden-fixture coverage justifies incremental splits.
9. **Remaining Oxlint Warnings (`54` warnings, `0` errors)**
   - Same `54` Cycle 3 advisories (`42` React Compiler + `12` test-only lint advisories); Cycle 4 edits introduced **`0` new warnings**.
