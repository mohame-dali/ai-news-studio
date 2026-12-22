# REMAINING_ISSUES.md — AI News Studio (`videofy-news-studio`)

Separated into genuine environment/external blockers, pending product decisions (`R-11`), and low-risk deferred maintenance through Cycle 6:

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
9. **Baseline Oxlint Advisories (`54` warnings, `0` errors)**
   - Same `54` pre-existing advisories (`42` React Compiler + `12` test advisories); Cycle 6 kept **`0` errors** and returned to **`54` warnings** across `197` linted files (down from `60` mid-cycle warnings).
10. **Cycle 6 E2E Demo Selector Coverage (`C6-2` / `C6-3`, `PARTIAL`)**
   - `C6-2` and `C6-3` in `scripts/e2e-playwright.mjs` skipped gracefully because the default demo project view did not expose a matching visible segment media-panel button at those selectors; all 17 baseline E2E tests plus `C6-1`, `C6-4`, and `C6-5` passed (`20 passed, 2 skipped, 0 failed`).
