# TEST_RESULTS.md — AI News Studio (`videofy-news-studio`)

**Date:** 2026-12-22 (Cycle 5 Final Verification)  
**Environment:** Linux `4.19.0-gvisor` x64 · Node `v22.24.0` · Bun `1.4.5` · FFmpeg `4.4.2` · Playwright Chromium `1247` · TypeScript `7.0.2`

## Verification Matrix (Cycle 5)

| Check | Exit | Result | Exact Cycle 5 Evidence |
|---|---|---|---|
| `npx tsc --noEmit` (`lint_applet`) | `0` | PASS | Clean TypeScript compilation across `src/`, `server/`, `server.ts`. |
| `npm run build` (`compile_applet`) | `0` | PASS | Clean `tsc && vite build` (`3,711` modules transformed in `1.71 s`). |
| `npm run lint:oxlint -- --quiet` | `0` | PASS | **`0 errors`, `54 warnings`** (`196 files`, `113 rules`, `288 ms`; **zero new warnings** in Cycle 5). |
| Full unit suite (`npx tsx --test src/lib/*.test.ts`) | `0` | PASS | **`383` tests, `73` suites, `383` pass, `0` fail, `0` cancelled, `0` skipped** (`62,332.07 ms`). |
| `src/lib/cycle5EditorialPipeline.test.ts` | `0` | PASS | **`6/6` pass** (`1.67 s` standalone): 6-category synthetic dataset, 9-field factual traceability + 5 epistemic classes + unverified claim detection, Openverse missing-license fix + 10-field media provenance + dedup/replacement, `8/8` Entity Vault SVGs + XSS/SSRF rejection + `unverified_candidate` gate, French `art. 49.3`/`15 janv. 2026`/`U.S.A.` + phonetic alignment + `.srt`/`.vtt`, `/api/ready` `dvids.implemented === false`. |
| `src/lib/cycle4ReadinessAndExtraction.test.ts` | `0` | PASS | Included in `73`-suite green run. |
| `src/lib/cycle3SecurityRegressions.test.ts` | `0` | PASS | Included in `73`-suite green run. |
| `node scripts/e2e-playwright.mjs` (`npm run test:e2e`) | `0` | PASS | **`17 passed, 0 skipped, 0 failed`** (Chromium UI startup, editor canvas, script edit, DVIDS `non implémenté`, ECB fixture click, real browser→server MP3 `15,597 B`, `EditConfig`, Export modal, `/ui-lab`, `Auth A`–`Auth H`). |
| `npm run smoke` | `0` | PASS | `3.00 s` `-14.0 LUFS` FFmpeg transcode, metadata SSRF `403`, `/api/health` & `/api/ready` `200` (`dvids: { configured: false, implemented: false, status: 'disabled' }`). |
| Dual-Orientation MP4 + `ffprobe` + `ebur128` | `0` | PASS | **9:16 (`1080x1920`)**: `h264/aac`, `2.000s`, **`-14.0 LUFS`**, `26,533 B`. **16:9 (`1920x1080`)**: `h264/aac`, `2.000s`, **`-14.0 LUFS`**, `26,527 B`. Leftover `/tmp/ainews-*` dirs: **`0`**. |
| `bun audit` | `0` | PASS | `No vulnerabilities found (checked 370 packages)` (`249 ms`). |
| Real Windows Host (`R-01`) | N/A | **BLOCKED** | Linux container only (`scripts/validate-windows.ps1` delivered in Cycle 4). |
| `docker build` | N/A | **BLOCKED** | No Docker daemon installed. |
| Python `pytest tests/` (`P1-PY`) | N/A | **BLOCKED** | Python `3.11.2`; no `pip`/`pytest`/FastAPI deps. |
