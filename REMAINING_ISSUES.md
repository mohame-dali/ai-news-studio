# REMAINING_ISSUES.md — AI News Studio (`videofy-news-studio`)

Separated honestly into **`BLOCKED`** environment/external blockers, **`NOT TESTED`** unconfigured/live integrations, pending product decisions (`R-11`), and **`DEFERRED`** maintenance through Cycle 12:

- **Resolved in Cycle 12 (`VERIFIED`):** Production integration of `animeMotionBridge.ts` (`sampleAnimePreset` across `renderSpec.ts`, `kineticTypography.ts`, `subBeatTimeline.ts`, `renderFrameAtTime.ts`), AntD v6 static `message` / `maskClosable` / focus-restoration warning cleanup (`0` AntD console warnings in E2E), streamlined multi-story export re-approval flow (`EM-5`), isolated Win32 `CTRL_C_EVENT` shutdown probe scripted in `scripts/validate-windows.ps1`, and full Linux regression (`407/407` unit, `28/28` E2E).
- **Resolved in Cycle 11 (`VERIFIED`):** Live `Edge TTS` French narration & `/api/transcode/audio-mp3` transcode (`-14.6 LUFS`), live `NASA` / `Wikimedia Commons` / `FreeNews` RSS discovery, live `Openverse` 429 degraded-mode cooldown & `ECB` timeout handling, fail-closed checks on all unconfigured keyed providers, and `bun.lock` (`35/35`) consistency.

## Genuine Environment / External Blockers (`BLOCKED`)
1. **`R-01` — Real Windows 11 Host Validation (`SCRIPT UPDATED` / Execution `BLOCKED`)**
   - Linux `4.19.0-gvisor` container has no Windows binaries (`pwsh`/`powershell`/`cmd.exe`/`wine` absent). `scripts/validate-windows.ps1` now tests real graceful `Ctrl+C` (`CTRL_C_EVENT`) shutdown via an isolated Win32 helper process (`AttachConsole` + `GenerateConsoleCtrlEvent(0, 0)`) instead of `Stop-Process -Force`; actual execution on Windows 11 (FFmpeg/path spaces & accents, `CTRL_C_EVENT` exit code, TCP port release) remains **`BLOCKED`** pending a Windows host.
2. **Docker Build & Runtime (`P1-DOCKER`, `PARTIAL` Static / `BLOCKED` Execution)**
   - No `docker`/`docker-compose`/`podman` daemon is present in this container. Static review of `Dockerfile` & `.dockerignore` passed (non-root `USER node`, `--frozen-lockfile`, `ffmpeg` + `fonts-dejavu-core`, `.env*` excluded), while `docker build` and runtime execution remain **`BLOCKED`**.
3. **Live Kokoro-82M (`BLOCKED` / Unconfigured)**
   - `KOKORO_TTS_URL` and `KOKORO_PYTHON_PATH` are unset and local model weights are absent (`kokoroAvailable: false` on `/api/ready`). Edge-vs-Kokoro live audio comparison cannot execute here.
4. **Live Ollama Inference (`BLOCKED` Offline)**
   - `ollama` binary is `MISSING` and `127.0.0.1:11434` is offline (`HTTP 503`). Offline request/response safety (prompt wrapping, timeout bounds, bounded stream `502`, rate limits, factual claim classification) is covered by unit tests, while live local LLM script generation remains **`BLOCKED` / `NOT TESTED`**.
5. **Python FastAPI Legacy Tests (`P1-PY`, `BLOCKED`)**
   - `6` test files exist under `tests/`; unused by the active Node runtime (`server.ts`). Container Python `3.11.2` lacks `pip`/`pytest`/FastAPI dependencies (`pyproject.toml` requires `>=3.12,<3.13`).
6. **`R-10` — DVIDS Live Connector (`BLOCKED` / `disabled`)**
   - Intentionally disabled (`providerStatuses.dvids.implemented: false`, `status: 'disabled'`) pending an approved specification and API credentials.
7. **`R-10B` — New Entity Vault SVG Candidates (`BLOCKED` / Pending Approval)**
   - Existing `8/8` SVGs pass provenance/XSS checks; staging candidates (`hotel-matignon`, `bercy-economie`) remain gated awaiting explicit approval and clean SVG artwork.

## Keyed External Providers (`NOT TESTED` Live)
8. **Unconfigured Keyed Media, News & AI Image APIs (`NOT TESTED` Live)**
   - `UNSPLASH_ACCESS_KEY`, `PIXABAY_API_KEY`, `PEXELS_API_KEY`, `EUROPEANA_API_KEY`, `FREENEWSAPI_KEY`, `WORLD_NEWS_API_KEY`, `MEDIASTACK_API_KEY`, `YOUTUBE_API_KEY`, `CLOUDFLARE_API_TOKEN`, `AZURE_MAI_API_KEY`, `POLLINATIONS_API_KEY`, `GEMINI_API_KEY`, and `COMFYUI_URL` are all `UNSET` in this container. Confirmed fail-closed `HTTP 200 (configured: false)` / `HTTP 503` responses without fabricated provenance; live authenticated calls require keys on a staging host.

## Pending Product Decisions (`PENDING APPROVAL`)
9. **`R-11` — Remaining Legacy & Disconnected Features**
   - `animeMotionBridge.ts`: **`INTEGRATED`** in Cycle 12 into production scene rendering (`renderSpec.ts`, `kineticTypography.ts`, `subBeatTimeline.ts`, `renderFrameAtTime.ts`).
   - `intro_outro_wipes/*.webm`: **`DEFER`** (requires FFmpeg server-side concat if enabled).
   - `player.reporterVideos`: **`KEEP` (schema/fingerprint) / `DEFER` (UI)**.
   - `POST /api/media/comfyui/generate`: **`KEEP`** compatibility alias.

## Deferred Maintenance (`DEFERRED`)
10. **Remaining Oversized Modules (`R-12`):** `mediaHandler.ts`, `articleGenerator.ts`, `editorialIntelligence.ts`, `scrapingHandler.ts`, `transcodeHandler.ts`.
11. **Non-Blocking Oxlint Advisories:** `57` oxlint warnings (`0` errors) across `200` files remain non-blocking (AntD deprecation console warnings resolved in Cycle 12).
