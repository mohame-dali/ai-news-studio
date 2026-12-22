# REMAINING_ISSUES.md — AI News Studio (`videofy-news-studio`)

Separated into genuine environment/external blockers, pending product decisions, and low-risk deferred maintenance:

## Genuine Environment / External Blockers (`BLOCKED`)
1. **`R-01` — Real Windows Host Execution (`BLOCKED`)**
   - `D:\AI-News-Studio\videofy_minimal` (`Node v25.4.0`, `FFmpeg 8.1.1`) unavailable here.
   - Reproducible Windows checklist: run `npm run check:env`, `npx tsx --test src/lib/*.test.ts`, `npm run smoke`, `npm run test:e2e`, and real MP3/MP4 exports with accented French filenames (`C:\Vidéos\Édition spéciale\...`).
2. **Docker Build (`P1-DOCKER`, `PARTIAL` / `docker build` `BLOCKED`)**
   - `bun install --frozen-lockfile --dry-run` passes; `.dockerignore` excludes `.cache`; zero static devDependencies in `server.ts`/`server/`. Docker daemon unavailable to run `docker build`.
3. **Python FastAPI Legacy Tests (`P1-PY`, `BLOCKED`)**
   - Active Node.js studio does **not** use `api/` or `pyproject.toml` (only optional `server/scripts/kokoro_worker.py` via `KOKORO_PYTHON_PATH`).
   - `pyproject.toml` targets Python `>=3.12,<3.13`; container provides Python `3.11.2` without `pip`, `pytest`, or FastAPI deps.
4. **`R-10` — DVIDS Live Connector (`BLOCKED`)**
   - No `DVIDS_API_KEY`; contract tests intentionally enforce `dvids.implemented === false`.
5. **External Keyed / Local AI Services (`BLOCKED` / unverified live)**
   - Live Ollama, Kokoro-82M, Edge TTS outbound synthesis, FreeNewsApi, WorldNews, Mediastack, YouTube, Unsplash, Pixabay, Pexels, Europeana, and AI image providers require live hosts/keys.

## Pending Product Decisions (`PENDING APPROVAL`)
6. **`R-11` — Technical Inventory of Disconnected / Legacy Features**

| Feature | Location | Connected to UI? | Used in Render? | Key Dependencies | Value | Risk (Integrate / Remove) |
|---|---|---|---|---|---|---|
| `animeMotionBridge` | `src/scenes/animeMotionBridge.ts` | `/ui-lab` only | No | `animejs` v5 | Seekable (`autoplay: false`) motion presets | Low risk to keep experimental; integrate only behind flag preserving `P0-C`. |
| Intro/Outro `.webm` wipes | `public/intro_outro_wipes/*.webm` | Sample list in `EditConfig.tsx` | No | WebM decoder / FFmpeg | Branded transitions | Live `<video>` canvas seek risks timing drift; prefer FFmpeg concat if approved. |
| `player.reporterVideos` | `src/types/index.ts`, `scriptFingerprint.ts:449` | No | No | Zod schema, fingerprint hash | Picture-in-picture host clips | Removing breaks saved project fingerprint compatibility; keep schema field. |
| `POST /api/media/comfyui/generate` | `server/handlers/mediaHandler.ts:3479` | Alias only (`ai-generate` used in UI) | Indirect | Local ComfyUI | Backwards-compatible API | Auth/rate-limited and tested; safe to retain as deprecated alias. |

## Deferred / Not Started
7. **`R-10B` — Institutional Entity Vault Expansion (`NOT STARTED`)**
   - `8/8` existing SVGs verified valid XML (`1200x800`, zero `<script>`/`onload=`). New institutional assets require verified provenance/licensing.
8. **`R-12` — Oversized Modules (`PARTIAL`)**
   - `mediaHandler.ts` (`5,610 LOC`), `articleGenerator.ts` (`4,633`), `editorialIntelligence.ts` (`4,081`), `scrapingHandler.ts` (`3,117`), `transcodeHandler.ts` (`2,862`). Incremental splits deferred to avoid unmotivated churn.
9. **Remaining Oxlint Warnings (`54` warnings, `0` errors)**
   - `42` React Compiler advisory rules (`20` `set-state-in-effect`, `13` `exhaustive-deps`, `5` `refs`, `3` `purity`, `1` `preserve-manual-memoization`) + `12` test-only unused-var/spread/array warnings. None indicate runtime defects; retained to avoid broad behavioral rewrites.
