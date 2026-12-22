# TEST_RESULTS.md — AI News Studio (`videofy-news-studio`)

**Date:** 2026-12-22 (Cycle 10 Final Verification)  
**Environment:** Linux `4.19.0-gvisor` x64 · Node.js `v22.24.0` · Bun `1.4.5` · FFmpeg `4.4.2` · Playwright Chromium `1247` · TypeScript `7.0.2`

## Verification Matrix (Cycle 10)

| Check | Status | Exit | Exact Cycle 10 Evidence |
|---|---|---|---|
| Complete Unit Suite (`npx tsx --test src/lib/*.test.ts`) | **VERIFIED** | `0` | Single fresh post-edit run: **`406` tests, `77` suites, `406` pass, `0` fail, `0` skipped (`68.76 s`)** — includes new `cycle10PipelineAcceptance.test.ts` (`4/4` pass). |
| Playwright E2E (`npm run test:e2e`) | **VERIFIED** | `0` | **`27 passed, 0 skipped, 0 failed`** (`EM-1`–`EM-4` across 7 viewports `375×812`..`1920×1080` with `0 px` overflow, `C6-1`–`C6-5`, `C7-1`, `Auth A`–`H`). |
| Browser → Server Certified `9:16` MP4 (`1080×1920`) | **VERIFIED** | `0` | Playwright real 3-story French project → UI approval → `POST /api/export/authorize` (`200`) → `ANFS` Canvas stream (`25,080,193 B`) → `POST /api/transcode` (`200`) → `<a download>`: `1,161,201 B`, `9.000 s` (`270` frames @ `30/1`), `h264`/`aac` `48 kHz` stereo, **`-14.0 LUFS`**, peak `-8.6 dBFS`, `0` decode errors, `0` leaked tmp dirs. Deterministic local PNG/WAV routes. |
| Browser → Server Certified `16:9` MP4 (`1920×1080`) | **VERIFIED** | `0` | Same real browser session switched to Horizontal `16:9`: `POST /api/export/authorize` (`200`) → `ANFS` Canvas stream (`32,451,631 B`) → `POST /api/transcode` (`200`) → `<a download>`: `1,316,171 B`, `9.000 s` (`270` frames @ `30/1`), `h264`/`aac` `48 kHz` stereo, **`-14.0 LUFS`**, peak `-8.6 dBFS`, `0` decode errors, `0` leaked tmp dirs. |
| Rendered Frame Pixel & Caption Inspection | **VERIFIED** | `0` | Extracted start/mid/end PNGs (`cycle10_{vertical_9x16,horizontal_16x9}_{start,mid,end}.png`) + 6-scene center samples (`0.75 s`–`8.25 s`): non-blank distinct scene RGBs, MAE `53.72`–`72.08`, bottom caption band `stdDev` `26.59`–`62.18`, zero draft watermark. |
| Certified Auth / Integrity Negative Matrix | **VERIFIED** | `0` | Live HTTP checks: `403` no-auth `/api/transcode`, `403` forged HMAC, `403` expired token, `403` bundle fingerprint mismatch, `403` unapproved story, `403` missing license, `403` unapproved AI visual, `403` post-approval script tampering, `409` client/server fingerprint mismatch. |
| `npx tsc --noEmit` (`lint_applet`) | **VERIFIED** | `0` | Clean TypeScript check across `src/`, `server/`, `server.ts`, `vite.config.ts`. |
| `npm run build` (`compile_applet`) | **VERIFIED** | `0` | Clean `tsc && vite build`. |
| `npm run lint:oxlint -- --quiet` | **VERIFIED** | `0` | **`0 errors`, `54 warnings`** (`200` files, `113` rules). |
| `npm run smoke` | **VERIFIED** | `0` | `dist/index.html`, FFmpeg `4.4.2`, `3.00 s` `-14.0 LUFS`, `tempCleanup=removed`, `/api/health` & `/api/ready` `200`, SSRF `403`. |
| `bun audit` | **VERIFIED** | `0` | `No vulnerabilities found (checked 370 packages)`. |
| Live External TTS / Stock / AI Providers | **NOT TESTED** | N/A | Offline/keyless container; browser pipeline used deterministic `48 kHz` WAV & local PNG routes. |
| Real Windows Host (`scripts/validate-windows.ps1`, `R-01`) | **BLOCKED** | N/A | `pwsh`/`powershell` absent in Linux `4.19.0-gvisor` container. |
| `docker build` | **BLOCKED** | N/A | `docker` daemon absent in container. |
| Python `pytest tests/` (`P1-PY`) | **BLOCKED** | N/A | No `pip`/`pytest`/FastAPI deps. |
| New Entity Vault SVGs (`R-10B` candidates) | **DEFERRED** | N/A | Existing `8/8` SVGs pass; candidates awaiting human-approved SVGs. |
