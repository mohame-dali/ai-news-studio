# TEST_RESULTS.md — AI News Studio (`videofy-news-studio`)

**Date:** 2026-12-22 (Cycle 9 Final Verification)  
**Environment:** Linux `4.19.0-gvisor` x64 · Node `v22.24.0` · Bun `1.4.5` · FFmpeg `4.4.2` · Playwright Chromium `1247` · TypeScript `7.0.2`

## Verification Matrix (Cycle 9)

| Check | Status | Exit | Exact Cycle 9 Evidence |
|---|---|---|---|
| `npx tsc --noEmit` (`lint_applet`) | **VERIFIED** | `0` | Clean TypeScript compilation across `src/`, `server/`, `server.ts`, `vite.config.ts`. |
| `npm run build` (`compile_applet`) | **VERIFIED** | `0` | Clean `tsc && vite build` (`3,713` modules transformed in `1.79 s`). |
| `npm run lint:oxlint -- --quiet` | **VERIFIED** | `0` | **`0 errors`, `54 warnings`** (`199 files`, `113 rules`, zero new warnings). |
| Full unit suite (`npx tsx --test src/lib/*.test.ts`) | **VERIFIED** | `0` | **`402` tests, `76` suites, `402` pass, `0` fail, `0` skipped** (after fixing canonical `approval.approvalFingerprint` test mutation in `cycle8ExportModalRegression.test.ts` — verified `7/7` pass). |
| `node scripts/e2e-playwright.mjs` (`npm run test:e2e`) | **VERIFIED** | `0` | **`27 passed, 0 skipped, 0 failed`** — includes `EM-1`–`EM-4` across **7 viewports** (`375×812`, `390×844`, `430×932`, `768×1024`, `1024×768`, `1366×768`, `1920×1080`) with **`0 px` document horizontal overflow**. |
| `npm run smoke` | **VERIFIED** | `0` | `dist/index.html`, FFmpeg `4.4.2`, `3.00 s` transcode **`-14.0 LUFS`**, `tempCleanup=removed`, SSRF `403`, `/api/health` & `/api/ready` `200`. |
| `bun audit` | **VERIFIED** | `0` | `No vulnerabilities found (checked 370 packages)`. |
| Certified MP4 9:16 (`POST /api/export/authorize` → `POST /api/transcode`) | **VERIFIED** | `0` | HTTP `200`, `video/mp4`, `50,530 B`, `h264` `1080×1920`, `aac` `48 kHz` stereo, `2.000 s`, **`-14.0 LUFS`**, `isDraft: false`, `0` leaked tmp dirs. Synthetic frames/WAV. |
| Certified MP4 16:9 (`POST /api/export/authorize` → `POST /api/transcode`) | **VERIFIED** | `0` | HTTP `200`, `video/mp4`, `50,522 B`, `h264` `1920×1080`, `aac` `48 kHz` stereo, `2.000 s`, **`-14.0 LUFS`**, `isDraft: false`, `0` leaked tmp dirs. Synthetic frames/WAV. |
| Direct unauthorized `POST /api/transcode` | **VERIFIED** | `0` | HTTP **`403`** rejected without valid authorization header. |
| Draft MP4 (`9:16` / `16:9`) & MP3 exports | **VERIFIED** | `0` | MP3 `25,389 B` (`audio/mpeg`), Draft 9:16 `540×960` `26,650 B`, Draft 16:9 `960×540` `26,698 B` (Cycle 8 verified). |
| Full browser Canvas + live TTS certified export | **NOT TESTED** | N/A | Requires live external TTS network call & full client frame capture pipeline. |
| Real Windows Host (`scripts/validate-windows.ps1`, `R-01`) | **BLOCKED** | N/A | Linux `4.19.0-gvisor` container only. |
| `docker build` | **BLOCKED** | N/A | No Docker daemon installed. |
| Python `pytest tests/` (`P1-PY`) | **BLOCKED** | N/A | Python `3.11.2`; no `pip`/`pytest`/FastAPI deps. |
| Live External APIs (DVIDS, Ollama, Kokoro, keyed stock/AI APIs) | **NOT TESTED** | N/A | Offline/keyless container; DVIDS remains unimplemented. |
| New Entity Vault SVGs (`R-10B` candidates) | **DEFERRED** | N/A | Existing `8/8` SVGs pass; candidates gated pending human-approved artwork. |
