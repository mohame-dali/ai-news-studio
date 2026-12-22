# TEST_RESULTS.md — AI News Studio (`videofy-news-studio`)

**Date:** 2026-12-22 (Cycle 11 Production Acceptance Verification)  
**Environment:** Linux `4.19.0-gvisor` x64 · Node.js `v22.24.0` · Bun `1.4.5` · FFmpeg `4.4.2` · Playwright Chromium `1247` · TypeScript `7.0.2`

## Verification Matrix (Cycle 11)

| Check | Status | Exit | Exact Cycle 11 Command & Evidence |
|---|---|---|---|
| **Complete Unit Suite** (`npx tsx --test src/lib/*.test.ts`) | **VERIFIED** | `0` | Fresh full run: **`406` tests, `77` suites, `406` pass, `0` fail, `0` skipped (`99.06 s`)**. |
| **Playwright E2E** (`npm run test:e2e`) | **VERIFIED** | `0` | **`27 passed, 0 skipped, 0 failed`** (`EM-1`–`EM-4` across 7 viewports `375×812`..`1920×1080` with `0 px` horiz overflow, `C6-1`–`C6-5`, `C7-1`, `Auth A`–`H`). |
| **TypeScript** (`npx tsc --noEmit` / `lint_applet`) | **VERIFIED** | `0` | Clean compilation across `src/`, `server/`, `server.ts`, `vite.config.ts`. |
| **Production Build** (`npm run build` / `compile_applet`) | **VERIFIED** | `0` | Clean `tsc && vite build`. |
| **Oxlint** (`npm run lint:oxlint -- --quiet`) | **VERIFIED** | `0` | **`0 errors`, `54 warnings`** (`200` files, `113` rules, `2.1 s`). |
| **Production Smoke** (`npm run smoke`) | **VERIFIED** | `0` | `dist/index.html`, FFmpeg `4.4.2`, `3.00 s` `-14.0 LUFS`, `tempCleanup=removed`, SSRF `403`, `/api/health` & `/api/ready` `200`. |
| **Dependency Audit & Lockfile** (`bun audit`, `bun.lock`) | **VERIFIED** | `0` | `0 vulnerabilities (370 packages)`; `35/35` `package.json` deps matched in `bun.lock` (`0` missing). |
| **Live Edge TTS & MP3 Transcode** (`POST /api/tts` → `/api/transcode/audio-mp3`) | **VERIFIED** | `0` | Live French synthesis (`fr-FR-HenriNeural` + `4` FR voices on `/api/tts/voices`), phonetic `[SVAAL-bahrd]` spoken and aligned to `"Svalbard"`, decoded `48 kHz` WAV → MP3 `146,349 B` (`48 kHz`, `2 ch`, `192 kbps`, `6.072 s`, **`-14.6 LUFS`**, `0` leaked tmp dirs). |
| **Live Unkeyed Media / RSS Providers** (`NASA`, `Wikimedia`, `FreeNews`, `Openverse 429`, `ECB`) | **VERIFIED** | `0` | NASA (`8` items, `Public Domain`), Wikimedia (`10`/`6` items, real attribution), FreeNews RSS (`248` French items); Openverse `HTTP 429` cleanly entered 60s cooldown (`degraded: true`, `0` fake items); ECB upstream timeout handled cleanly (`degraded: true`). |
| **Keyed / Unconfigured AI, Media, News & YouTube Providers** | **VERIFIED Fail-Closed / `NOT TESTED` Live** | N/A | All keys `UNSET`: Unsplash/Pixabay/Pexels/Europeana/WorldNews/Mediastack/YouTube/Cloudflare AI/Azure MAI/Pollinations/Google AI Studio/ComfyUI return `configured: false` / `HTTP 503` without fabricating items or licenses; `DVIDS` `implemented: false`. |
| **Cross-Environment Certified Export (`9:16` & `16:9`)** | **VERIFIED (Linux) / `BLOCKED` (Win/Docker)** | `0` | Deterministic Cycle 10 browser-to-server `1080×1920` & `1920×1080` `-14.0 LUFS` pipeline green on Linux; `BLOCKED` on Windows/Docker hosts. |
| **Real Windows 11 Host (`scripts/validate-windows.ps1`, `R-01`)** | **BLOCKED** | N/A | `pwsh`/`powershell`/`cmd.exe` absent on Linux `4.19.0-gvisor`; note `validate-windows.ps1` uses `Stop-Process -Force` rather than interactive `Ctrl+C`. |
| **Docker Build & Runtime (`Dockerfile`)** | **BLOCKED** | N/A | `docker`/`podman` daemon absent (`Dockerfile`/`.dockerignore` statically audited only). |
| **Live Kokoro-82M & Live Ollama Inference** | **BLOCKED** | N/A | `KOKORO_*` unset & `ollama` binary/daemon absent (`HTTP 503` clean error verified). Offline resilience verified in `kokoroCircuitBreaker.test.ts` & `lotBOllamaHardening.test.ts`. |
| **Python FastAPI Legacy Tests (`tests/`, `P1-PY`)** | **BLOCKED** | N/A | Container Python `3.11.2` lacks `pytest`/FastAPI deps (`pyproject.toml` requires `>=3.12,<3.13`). |
| **New Entity Vault SVGs (`R-10B` candidates)** | **DEFERRED** | N/A | `8/8` existing SVGs pass; candidates gated pending human approval. |
