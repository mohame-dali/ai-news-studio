# TEST_RESULTS.md — AI News Studio (`videofy-news-studio`)

**Date:** 2026-12-22 (Cycle 4 Final Verification)  
**Environment:** Linux `4.19.0-gvisor` x64 · Node `v22.24.0` · Bun `1.4.5` · FFmpeg `4.4.2` · Playwright Chromium `1247` · TypeScript `7.0.2`

## Verification Matrix

| Check | Exit | Result | Exact Cycle 4 Evidence |
|---|---|---|---|
| `npx tsc --noEmit` (`lint_applet`) | `0` | PASS | Clean TypeScript compilation across `src/`, `server/`, `server.ts`. |
| `npm run build` (`compile_applet`) | `0` | PASS | Clean `tsc && vite build` (`3,711` modules transformed in `1.84 s`). |
| `npm run lint:oxlint -- --quiet` | `0` | PASS | **`0 errors`, `54 warnings`** (`191 files`, `113 rules`, `419 ms`; zero new warnings in Cycle 4 files). |
| Full unit suite (`npx tsx --test --test-reporter=spec src/lib/*.test.ts`) | `0` | PASS | **`377` tests, `72` suites, `377` pass, `0` fail, `0` cancelled, `0` skipped** (`60,536.18 ms`). |
| `src/lib/cycle4ReadinessAndExtraction.test.ts` | `0` | PASS | **`3/3` pass** (`548.16 ms`): `mp3ExportHandler` allowlist/RIFF/Windows path helpers, real FFmpeg MP3 + NaN fallback + `504` cleanup, `resolveListenPort` bounds + idempotent `createGracefulShutdownHandler`. |
| `src/lib/cycle3SecurityRegressions.test.ts` | `0` | PASS | **`4/4` pass** (`776.61 ms`): `429` rate limit + zero secret leak, `413` `>50 MB` fast-fail, HMAC integrity/nonce replay, Windows accented French concat escaping. |
| `src/lib/masterDevUpgrades.test.ts` | `0` | PASS | **`9/9` pass** (`1,044.92 ms`, incl. sandbox `window.fetch` getter-only tests & `R-02`–`R-10C`). |
| `node scripts/e2e-playwright.mjs` (`npm run test:e2e`) | `0` | PASS | **`17 passed, 0 skipped, 0 failed`** (`StartPage`, Editor, Script edit, DVIDS truthfulness, ECB fixture click, real browser→server MP3 `15,597 B`, `EditConfig`, Export modal, `/ui-lab`, `Auth A`–`Auth H`). |
| `npm run smoke` | `0` | PASS | `3.00s` `-14.0 LUFS` transcode, metadata SSRF `403`, `/api/health` & `/api/ready` `200` (`17` explicit `providerStatuses`). |
| `bun audit` | `0` | PASS | `No vulnerabilities found (checked 370 packages)` (`391 ms`). |
| `node scripts/check-environment.js` | `0` | PASS | Node `v22.24.0`, FFmpeg `4.4.2`, Edge TTS / Kokoro diagnostics green. |
| Dual-Orientation FFmpeg + `ffprobe` + `ebur128` | `0` | PASS | **MP3:** `200`, `3.024s`, `193.6 kbps`, **`-14.2 LUFS`**. **MP4 9:16:** `200`, `1080x1920`, `h264/aac`, `1.000s`, **`-13.9 LUFS`**. **MP4 16:9:** `200`, `1920x1080`, `h264/aac`, `1.000s`, **`-13.9 LUFS`**. Leftover `/tmp/ainews-*` after cleanup: **`0`**. |
| Real Windows Host (`R-01`) | N/A | **BLOCKED** | Linux container only (`scripts/validate-windows.ps1` delivered for local Windows run). |
| `docker build` | N/A | **BLOCKED** | No Docker daemon installed (static Dockerfile / `.dockerignore` / runtime dependency checks passed). |
| Python `pytest tests/` (`P1-PY`) | N/A | **BLOCKED** | Python `3.11.2`; no `pip`/`pytest`/FastAPI deps (`pyproject.toml` targets `3.12`). |

## Cycle 4 Performance & Resource Measurements (Measured Directly)

| Measurement | Observed Value | Classification | Notes |
|---|---|---|---|
| Cold `node server.ts` startup → `/api/health` `200` | **`1,974 ms`** | Acceptable | Includes ESM/strip-types loading & route wiring (`OLLAMA_AUTO_START=0`). |
| Graceful `SIGTERM` shutdown → exit `0` | **`13.22 ms`** | Fast / Clean | Verified `Arrêt gracieux suite au signal SIGTERM...` log & clean exit code `0`. |
| 50-segment timeline sync (`225 s` edition, 5 tabs × 10 segs) | **`4.5 ms`** | Fast / Non-blocking | Pure deterministic timing sync stays well under 16 ms frame budget. |
| Oversized `51 MB` MP3 upload rejection (`413`) | **`263.81 ms`** | Fast-fail | Immediate `Content-Length` pre-check prevents slow socket reads; `rssDelta` reflects Node client `Buffer.alloc(51 MB)` allocation inside same test process (`+146.9 MB`). |
| Real 3s stereo WAV → MP3 (`192 kbps`, `-14.2 LUFS`) | **`559 ms`** | Acceptable | Produces `73,197 B` MP3 with `0` temp-dir leaks. |
| Real 6-frame `9:16` (`1080x1920`) / `16:9` (`1920x1080`) MP4 | **`871 ms` / `828 ms`** | Acceptable | Both H.264/AAC `48 kHz` stereo, `-13.9 LUFS`, `0` leftover temp dirs. |
| 4 simultaneous MP3 requests (`TRANSCODE_MAX_CONCURRENT=2`) | **`[200, 200, 429, 429]`** | Enforced Guard | Excess concurrent requests cleanly shed with `429` without process instability or temp leaks. |
| Benchmark worker steady-state memory | **`280 MB RSS / 68 MB heap`** | Bounded | Measured after full transcode & timeline benchmark pass. |
