# TEST_RESULTS.md — AI News Studio (`videofy-news-studio`)

**Date:** 2026-12-22 (Cycle 7 Final Verification)  
**Environment:** Linux `4.19.0-gvisor` x64 · Node `v22.24.0` · Bun `1.4.5` · FFmpeg `4.4.2` · Playwright Chromium `1247` · TypeScript `7.0.2`

## Verification Matrix (Cycle 7)

| Check | Status | Exit | Exact Cycle 7 Evidence |
|---|---|---|---|
| `npx tsc --noEmit` (`lint_applet`) | **VERIFIED** | `0` | Clean TypeScript compilation across `src/`, `server/`, `server.ts`, `vite.config.ts`. |
| `npm run build` (`compile_applet`) | **VERIFIED** | `0` | Clean `tsc && vite build` (`3,713` modules transformed in `1.78 s`; `dist/index.html` `1.97 kB`). |
| `npm run lint:oxlint -- --quiet` | **VERIFIED** | `0` | **`0 errors`, `54 warnings`** (`198 files`, `113 rules`, `387 ms`; zero new warnings vs Cycle 6). |
| Full unit suite (`npx tsx --test src/lib/*.test.ts`) | **VERIFIED** | `0` | **`395` tests, `75` suites, `395` pass, `0` fail, `0` cancelled, `0` skipped** (`67,749.5 ms`). |
| `src/lib/cycle7ProductionHardening.test.ts` | **VERIFIED** | `0` | **`4/4` pass** (`10.81 s` standalone): bind-exposure check (`dev:local` + whitespace-token guard), Bearer 401 & zero wildcard CORS across protected routes, Openverse 429 60s cooldown + zero redundant traffic + zero fabricated metadata/licenses + independent approval/export auth, full Cycle 5 dataset acceptance + save/reload + post-edit invalidation + replacement non-inheritance + monotonic SRT/VTT + real FFmpeg MP3 & `9:16`/`16:9` MP4. |
| `node scripts/e2e-playwright.mjs` (`npm run test:e2e`) | **VERIFIED** | `0` | **`23 passed, 0 skipped, 0 failed` (total 23)** — all 17 baseline tests + `C6-1`, `C6-2` (fixed selector, all 10 fields visible), `C6-3` (fixed selector, 10-field card visible), `C7-1` (Openverse 60s degraded-mode UI notice), `C6-4`, `C6-5`, `Auth A`–`Auth H`. |
| `npm run smoke` | **VERIFIED** | `0` | `dist/index.html`, FFmpeg `4.4.2`, `3.00 s` transcode **`-14.0 LUFS`**, `tempCleanup=removed`, SSRF guard, `/api/health` & `/api/ready` `200` (`dvids.implemented: false`), metadata SSRF `403`. |
| MP3 & Dual-Orientation MP4 Exports (`ffmpeg` + `ffprobe`) | **VERIFIED** | `0` | Browser→server MP3 `15,597 B` (`audio/mpeg`); CLI 2s MP3 `49,581 B`; **9:16 (`1080x1920`)** `h264/aac` `2.000s` `41,297 B`; **16:9 (`1920x1080`)** `h264/aac` `2.000s` `41,291 B`. |
| Leftover temp dirs (`ls -d /tmp/ainews-*`) | **VERIFIED** | `0` | **`0`** (`NO_LEFTOVER_TMP_DIRS`). |
| `bun audit` | **VERIFIED** | `0` | `No vulnerabilities found (checked 370 packages)` (`210 ms`). |
| Real Windows Host (`scripts/validate-windows.ps1`, `R-01`) | **BLOCKED** | N/A | Linux `4.19.0-gvisor` container only (`pwsh`/`powershell`/`cmd.exe`/`wine` absent). Script statically hardened so `$ffprobeCmd` resolves from `FFMPEG_PATH` / `FFPROBE_PATH`. |
| `docker build` | **BLOCKED** | N/A | No Docker daemon installed. |
| Python `pytest tests/` (`P1-PY`) | **BLOCKED** | N/A | Python `3.11.2`; no `pip`/`pytest`/FastAPI deps. |
| Live External APIs (DVIDS, Ollama, Kokoro, keyed stock/AI APIs) | **NOT TESTED** | N/A | Offline/keyless container; DVIDS remains unimplemented (`implemented: false`). |
| New Entity Vault SVGs (`R-10B` candidates) | **DEFERRED / BLOCKED** | N/A | Existing `8/8` SVGs pass; candidates remain gated pending human-approved artwork. |
