# REMAINING_ISSUES.md — AI News Studio (`videofy-news-studio`)

Separated into **`BLOCKED`** environment/external blockers, pending product decisions (`R-11`), **`DEFERRED`** maintenance, and **`NOT TESTED`** live external services through Cycle 10:

- **Resolved in Cycle 10 (`VERIFIED`):** Full browser-to-server certified multi-story MP4 export pipeline (`1080×1920` Vertical & `1920×1080` Horizontal) verified end-to-end inside Playwright Chromium (real approval gate → `POST /api/export/authorize` → Canvas ANFS stream → `POST /api/transcode` → browser `<a download>` → FFprobe/EBU R128/frame pixel inspection). Also fixed AntD Form synchronization of `seg.texts` / `seg.wordTimings` / approval metadata in `EditPage.tsx` and reconciled unit test totals via a single fresh complete run (`406/406` pass, `77` suites, `0` fail, `0` skipped).

## Genuine Environment / External Blockers (`BLOCKED`)
1. **`R-01` — Real Windows Host Execution (`BLOCKED`)**
   - Checked container environment (`command -v pwsh powershell` absent; Linux `4.19.0-gvisor` x64). Target host (`Windows 11`, `Node v25.4.0`, `FFmpeg 8.1.1`) remains unavailable here. `scripts/validate-windows.ps1` is ready for local Windows execution.
2. **Docker Image Build (`P1-DOCKER`, `PARTIAL` / `docker build` `BLOCKED`)**
   - `command -v docker` absent (no Docker daemon in container). Static Dockerfile/`.dockerignore` review was clean, while live `docker build` remains **`BLOCKED`**.
3. **Python FastAPI Legacy Tests (`P1-PY`, `BLOCKED`)**
   - Unused by active Node runtime (`server.ts`); Python lacks `pip`/`pytest`/FastAPI deps (`pyproject.toml` requires `>=3.12,<3.13`).
4. **`R-10` — DVIDS Live Connector (`PARTIAL` Contract / `BLOCKED` Live)**
   - `/api/ready` truthfully reports `providerStatuses.dvids.implemented: false` and `status: 'disabled'`; live DVIDS search remains **`BLOCKED`**.
5. **External Keyed / Live Network AI & Media Services (`NOT TESTED`)**
   - Live Edge TTS outbound synthesis, Kokoro-82M runtime, Ollama live inference, FreeNewsApi, WorldNews, Mediastack, YouTube, Unsplash, Pixabay, Pexels, Europeana, and AI image APIs remain **`NOT TESTED`** in this offline/keyless environment (Cycle 10 browser export acceptance used deterministic `48 kHz` WAV TTS and local PNG image routes).
6. **`R-10B` — Adding New Institutional SVG Visuals (`PARTIAL`: Framework `COMPLETED`, New Assets `BLOCKED`)**
   - Provenance/XSS validation framework completed; promoting candidate SVGs (`hotel-matignon`, `bercy-economie`) remains **`BLOCKED`** awaiting human-approved artwork.

## Pending Product Decisions (`PENDING APPROVAL`)
7. **`R-11` — Legacy & Disconnected Features Decision Table**
   - `animeMotionBridge.ts` (`/ui-lab` only): **`DEFER`**
   - `intro_outro_wipes/*.webm`: **`DEFER`**
   - `player.reporterVideos` (Zod schema + `scriptFingerprint.ts` input): **`KEEP` (schema) / `DEFER` (UI)**
   - `POST /api/media/comfyui/generate`: **`KEEP`**

## Deferred / Low-Risk Maintenance (`DEFERRED` / `PARTIAL`)
8. **Remaining Oversized Modules (`R-12`, `PARTIAL`):** `mediaHandler.ts`, `articleGenerator.ts`, `editorialIntelligence.ts`, `scrapingHandler.ts`, `transcodeHandler.ts` left unchanged outside bug/pipeline scope.
9. **Baseline Oxlint Advisories (`DEFERRED`):** `54` pre-existing warnings, **`0` errors** (`200` files checked).
10. **Ant Design v6 Static Call / Modal Prop Warnings (`DEFERRED`):** Pre-existing console warnings (`maskClosable` deprecated -> `mask.closable`, static `message` context warning) observed during Chromium runs; non-blocking UI behavior unchanged.
11. **Windows Graceful Shutdown Probe (`scripts/validate-windows.ps1`, `NOT TESTED` on host):** PowerShell `Stop-Process -Force` should be verified interactively on Windows (`R-01`).
