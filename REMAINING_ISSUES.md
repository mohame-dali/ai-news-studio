# REMAINING_ISSUES.md — AI News Studio (`videofy-news-studio`)

Separated into **`BLOCKED`** environment/external blockers, pending product decisions (`R-11`), **`DEFERRED`** maintenance, and **`NOT TESTED`** live external services through Cycle 9:

- **Resolved in Cycle 8–9 (`VERIFIED`):** Export modal viewport overflow (fixed across all viewports), 5-subject compact grouping, editor mobile horizontal overflow (`+110 px` → `0 px` across `375×812`..`1920×1080`), and server-side certified MP4 transcode (`1080×1920` & `1920×1080` at `-14.0 LUFS`).
- **Remaining Scope (`NOT TESTED` / `BLOCKED`):** Full browser-side Canvas capture + live Edge TTS certified multi-story export with rendered subtitle overlays remains **`NOT TESTED`** end-to-end in offline headless mode (server-side certified authorization + FFmpeg `1080×1920` & `1920×1080` transcode is **`VERIFIED`** with synthetic frames/WAV).

## Genuine Environment / External Blockers (`BLOCKED`)
1. **`R-01` — Real Windows Host Execution (`BLOCKED`)**
   - Target environment (`Windows 11`, `Node v25.4.0`, `FFmpeg 8.1.1`) is unavailable in this Linux `4.19.0-gvisor` container (`powershell`/`pwsh`/`cmd.exe` absent). Reproducible `scripts/validate-windows.ps1` remains ready for local Windows verification.
2. **Docker Image Build (`P1-DOCKER`, `PARTIAL` / `docker build` `BLOCKED`)**
   - Static audit green (`0` runtime `devDependencies`, non-root `USER node`, `.dockerignore` verified). Actual `docker build` remains **BLOCKED** (no Docker daemon).
3. **Python FastAPI Legacy Tests (`P1-PY`, `BLOCKED`)**
   - Unused by active Node runtime (`server.ts`); Python `3.11.2` lacks `pip`/`pytest`/FastAPI deps (`pyproject.toml` requires `>=3.12,<3.13`).
4. **`R-10` — DVIDS Live Connector (`PARTIAL` Contract / `BLOCKED` Live)**
   - Contract alignment completed in Cycle 5: `/api/ready` returns `providerStatuses.dvids.implemented: false` and `status: 'disabled'` even when `DVIDS_API_KEY` is configured, matching `PLANNED_EXTERNAL_RANKER_PROVIDERS.dvids.implemented === false` and `ReplaceMedia.tsx` (`non implémenté`). Live DVIDS search remains **BLOCKED** without credentials and approved connector spec.
5. **External Keyed / Local AI Services (`BLOCKED` unverified live)**
   - Live Ollama, Kokoro-82M, outbound Edge TTS network calls, FreeNewsApi, WorldNews, Mediastack, YouTube, Unsplash, Pixabay, Pexels, Europeana, and AI image APIs remain unverified live in this offline/keyless container.
6. **`R-10B` — Adding New Institutional SVG Visuals (`PARTIAL`: Framework `COMPLETED`, New Assets `BLOCKED`)**
   - Provenance schema, SVG XSS/SSRF validator, and `unverified_candidate` integration gate are `COMPLETED` (`src/lib/entityVaultProvenance.ts`). Promoting candidates (`hotel-matignon`, `bercy-economie`) into active `public/assets/entities/manifest.json` remains **BLOCKED** pending manually verified, human-approved SVGs to avoid unverified asset proliferation.

## Pending Product Decisions (`PENDING APPROVAL`)
7. **`R-11` — Legacy & Disconnected Features Decision Table**

| Feature | Location | Current Status | Recommendation | Technical Rationale & Risk |
|---|---|---|---|---|
| `animeMotionBridge.ts` | `src/scenes/animeMotionBridge.ts` | Connected only to `/ui-lab`; `autoplay: false`, `4/4` unit tests pass; unused by `renderFrameAtTime.ts` | **`DEFER`** | Experimental motion bridge works cleanly in `/ui-lab` sandbox with zero `Math.random()`. Integrating into production rendering requires strict `P0-C` seek-time parity enforcement. |
| `intro_outro_wipes/*.webm` | `public/intro_outro_wipes/` | Referenced only in `EditConfig.tsx` sample asset selector; unused in active render/export | **`DEFER`** | Frame-by-frame Canvas `<video>` seek on `.webm` wipes introduces decoder lag & frame-parity risk; concatenate server-side in FFmpeg if activated later. |
| `player.reporterVideos` | `src/types/index.ts:1487,1777`, `src/lib/scriptFingerprint.ts:449` | Zod schema field + `scriptFingerprint.ts` hash input; no UI or renderer wiring | **`KEEP` (schema) / `DEFER` (UI)** | Removing from Zod or `scriptFingerprint.ts` breaks backward compatibility for saved projects and stored script approval hashes. |
| `POST /api/media/comfyui/generate` | `server/handlers/mediaHandler.ts:3479` | Active auth/rate-limited compatibility alias tested in suite; UI calls `/api/media/ai-generate` | **`KEEP`** | Minimal maintenance cost; removing breaks existing API and regression tests without tangible benefit. |

## Deferred / Low-Risk Maintenance (`PARTIAL`)
8. **Remaining Oversized Modules (`R-12`, `PARTIAL`)**
   - `mp3ExportHandler.ts` cleanly extracted in Cycle 4 (`transcodeHandler.ts` `2,744` LOC). Remaining large modules (`mediaHandler.ts`, `articleGenerator.ts`, `editorialIntelligence.ts`, `scrapingHandler.ts`) kept intact to avoid gratuitous churn.
9. **Baseline Oxlint Advisories (`54` warnings, `0` errors — `DEFERRED`)**
   - Same `54` pre-existing advisories (`42` React Compiler + `12` test advisories); Cycle 7 kept **`0` errors** and **`54` warnings** across `198` linted files.
10. **Cycle 6 E2E Skips (`C6-2` / `C6-3`) — RESOLVED in Cycle 7 (`VERIFIED`)**
   - Fixed accessible-name selectors in `scripts/e2e-playwright.mjs` (both UI features already existed and rendered all 10 provenance fields). Added `C7-1` Openverse 60s degraded-mode alert verification. Suite now runs at **`23 passed, 0 skipped, 0 failed`**.
11. **Windows Graceful Shutdown Probe Note (`scripts/validate-windows.ps1`, `NOT TESTED` on host)**
   - Fixed `$ffprobeCmd` resolution for custom `FFMPEG_PATH` / `FFPROBE_PATH` installs. Note that PowerShell `Stop-Process -Force` terminates immediately rather than simulating POSIX `SIGTERM`; graceful signal handling should be verified interactively on Windows (`R-01`).
