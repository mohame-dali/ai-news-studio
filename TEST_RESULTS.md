# TEST_RESULTS.md — AI News Studio (`videofy-news-studio`)

**Date:** 2026-12-22 (Cycle 12 Verification)  
**Environment:** Linux `4.19.0-gvisor` x64 · Node.js `v22.24.0` · Bun `1.4.5` · FFmpeg `4.4.2` · Playwright Chromium `1247` · TypeScript `7.0.2`

## Verification Matrix (Cycle 12)

| Check | Status | Exit | Exact Cycle 12 Command & Evidence |
|---|---|---|---|
| **Complete Unit Suite** (`npx tsx --test src/lib/*.test.ts`) | **VERIFIED** | `0` | Fresh full run: **`407` tests, `77` suites, `407` pass, `0` fail, `0` skipped (`73.3 s`)** (includes `animeJsIntegrationAndUiLab.test.ts` subtest 5 verifying production `sampleAnimePreset` wiring & seek determinism). |
| **Playwright E2E** (`npm run test:e2e`) | **VERIFIED** | `0` | **`28 passed, 0 skipped, 0 failed (total 28)`** (`EM-1`–`EM-5` across 7 viewports `375×812`..`1920×1080` with `0 px` horiz overflow, `C6-1`–`C6-5`, `C7-1`, `Auth A`–`H`; **`0` AntD deprecation/static-context console warnings** verified across main & export-modal flows; `EM-5` verified re-approval banner + story #2 focus routing). |
| **TypeScript** (`npx tsc --noEmit` / `lint_applet`) | **VERIFIED** | `0` | Clean compilation (`0` errors) across `src/`, `server/`, `server.ts`, `vite.config.ts`. |
| **Production Build** (`npm run build` / `compile_applet`) | **VERIFIED** | `0` | Clean `tsc && vite build`. |
| **Oxlint** (`npm run lint:oxlint -- --quiet`) | **VERIFIED** | `0` | **`0 errors`, `57 warnings`** (`200` files). |
| **Production Smoke** (`npm run smoke`) | **VERIFIED** | `0` | `dist/index.html` (`1973 B`), FFmpeg `4.4.2`, `3.00 s` `-14.0 LUFS`, `tempCleanup=removed`, SSRF `403`, `/api/health`, `/api/ready`, & `/ui-lab` `200`. |
| **Dependency Audit** (`bun audit`) | **VERIFIED** | `0` | `0 vulnerabilities` across `370` packages. |
| **Static AntD / Determinism Audits (`grep`)** | **VERIFIED** | `0` | Zero static `import { message } from "antd"` or `maskClosable` remaining in `src/`. Zero `Math.random()` executable calls in `src/scenes/`. |
| **Live Providers (`Edge TTS`, `NASA`, `Wikimedia`, `FreeNews`, `Openverse 429`, `ECB`)** | **VERIFIED (Cycle 11)** | `0` | Verified live in Cycle 11 (`-14.6 LUFS` MP3, `248` RSS items, Openverse 60s `429` cooldown, fail-closed unconfigured keyed APIs). Not re-polled in Cycle 12 (no server media/TTS handler changes). |
| **Real Windows 11 Host (`scripts/validate-windows.ps1`, `R-01`)** | **SCRIPT UPDATED / `BLOCKED` Execution** | N/A | Updated to isolated Win32 `CTRL_C_EVENT` (`AttachConsole` + `GenerateConsoleCtrlEvent(0, 0)`) probe in step `[9/9]`; Windows 11 execution remains `BLOCKED` on Linux `4.19.0-gvisor`. |
| **Docker Build & Runtime (`Dockerfile`)** | **BLOCKED** | N/A | `docker`/`podman` daemon absent (`Dockerfile`/`.dockerignore` statically audited only). |
| **Live Kokoro-82M & Live Ollama Inference** | **BLOCKED** | N/A | `KOKORO_*` unset & `ollama` binary/daemon absent (`HTTP 503` clean error verified). Offline resilience verified in `kokoroCircuitBreaker.test.ts` & `lotBOllamaHardening.test.ts`. |
| **Python FastAPI Legacy Tests (`tests/`, `P1-PY`)** | **BLOCKED** | N/A | Container Python `3.11.2` lacks `pytest`/FastAPI deps (`pyproject.toml` requires `>=3.12,<3.13`). |
| **New Entity Vault SVGs (`R-10B` candidates)** | **DEFERRED** | N/A | `8/8` existing SVGs pass; candidates gated pending human approval. |
