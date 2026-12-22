# COMPLETED_FEATURES.md — AI News Studio (`videofy-news-studio`)

All items with status **`VERIFIED`** / **`COMPLETED`** through Cycle 11 (distinguishing local deterministic verification from live-network checks on this Linux host):

1. **Cycle 11 — Live Unkeyed Provider & Real Edge TTS Verification (`VERIFIED` on Linux host; Keyed/Ollama/Kokoro/Windows/Docker `BLOCKED` or `NOT TESTED`)**
   - **Live Edge TTS (`msedge-tts`):** Verified `4` French voices via `/api/tts/voices` and real live French speech synthesis (`"Le 15 janv. 2026, la station du Svalbard [SVAAL-bahrd] confirme une hausse de huit degrés."`) via `POST /api/tts` (`HTTP 200`, `durationSec = 5.663–6.05 s`, spoken `[SVAAL-bahrd]` aligned back to display `"Svalbard"` via `alignWordTimingsToDisplay`), plus live Edge MP3 → WAV → `POST /api/transcode/audio-mp3?bitrateKbps=192` (`HTTP 200`, `audio/mpeg`, `146,349 B`, `48000 Hz`, `2 ch`, `192 kbps`, `6.072 s`, **`-14.6 LUFS`**, `0` leaked tmp dirs).
   - **Live Unkeyed Media / RSS Providers:** Verified live `NASA` (`GET /api/media/nasa?query=Earth&mediaType=image`, `8` items, authentic `Public Domain` license & `JPL` attribution), live `Wikimedia Commons` (`10` items for `Eiffel Tower`, `6` for `navy`, real attribution & license metadata), and live `FreeNews` RSS (`GET /api/news/trending`, `248` live French items).
   - **Live Resilience & Fail-Closed Handling:** Observed and verified real upstream `Openverse` `HTTP 429` cooling down cleanly for 60s (`degraded: true`, `0` fabricated licenses/items), real upstream `ECB` request timeout handling (`degraded: true`), offline `Ollama` `HTTP 503` without fabricated scripts (`ollama` missing/offline), and `HTTP 503` / `configured: false` across all unconfigured keyed media/AI/YouTube/news providers (`DVIDS` remains `implemented: false`).
   - **Packaging & Lockfile Audit:** Verified `35/35` dependencies in `package.json` match `bun.lock` (`0` missing entries, `bun audit` = `0` vulnerabilities). Static inspection of `Dockerfile` & `.dockerignore` confirmed frozen lockfile, non-root `USER node`, `ffmpeg` + `fonts-dejavu-core`, `/api/health` probe, and secret exclusions (runtime `docker build` & Windows `validate-windows.ps1` remain `BLOCKED` here).

2. **Cycle 10 — Full Browser-to-Server Certified Production MP4 Pipeline (`9:16` & `16:9`) (`VERIFIED`)**
   - Executed end-to-end inside Playwright Chromium (real approval UI → `POST /api/export/authorize` → Canvas `ANFS` capture → `POST /api/transcode` → `<a download>`): `1080×1920` (`1,161,201 B`, `-14.0 LUFS`) & `1920×1080` (`1,316,171 B`, `-14.0 LUFS`), `0` decode errors, `0` leaked tmp dirs, plus `src/lib/editPage` AntD Form sync fix (`seg.texts`, `seg.wordTimings`, approval fields) and `cycle10PipelineAcceptance.test.ts` (`4/4` pass).

3. **Cycle 9 — Responsive Editor Hardening (`0 px` Overflow Across 7 Viewports) (`VERIFIED`)**
   - Removed `+110 px` mobile horizontal overflow (`375×812`..`1920×1080`) without global `overflow-hidden`.

4. **Cycle 8 — Export & Download Modal Viewport Repair & Per-Subject Compaction (`VERIFIED`)**
   - Fixed `.export-download-modal` CSS (`max-height: calc(100dvh - 32px)`) and grouped 5-subject compact validation rows.

5. **Cycle 7 — Zero-Skip Browser E2E Coverage, Dev Bind Security & Openverse 429 UI (`VERIFIED`)**
   - Fixed `C6-2`/`C6-3` selectors, added `C7-1` Openverse 60s degraded-mode alert, exported `evaluateDevBindExposure()`, added `"dev:local"`, and fixed `$ffprobeCmd` lookup in `scripts/validate-windows.ps1`.

6. **Cycle 1–6 Baseline Capabilities (`VERIFIED`)**
   - Factual traceability 5-category UI/gating (`EditorialWorkspace.tsx`), 10-field media provenance (`SegmentVisualIntelligencePanel.tsx` / `ReplaceMedia.tsx`), Openverse missing-license fix, Entity Vault Zod/XSS SVG guard (`8/8` assets), SSRF/HMAC/rate-limit guards, graceful shutdown, `-14.0 LUFS` transcode, and `Auth A–H` in-memory Bearer isolation.
