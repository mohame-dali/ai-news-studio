# TEST_RESULTS.md — AI News Studio (`videofy-news-studio`)

All commands executed on **Linux `4.19.0-gvisor` x64 · Node `v22.24.0` · Bun `1.4.5` · FFmpeg `4.4.2` · Playwright Chromium `1247`**.

| Command | Result | Exact Details |
|---|---|---|
| `npx tsc --noEmit` (`lint_applet`) | PASS | Exit `0` (`TSC_OK`). |
| `npm run build` (`compile_applet`) | PASS | Build succeeded cleanly. |
| `npm run lint:oxlint` | PASS | **`0 errors`, `88 warnings`** across `188 files`, `113 rules`, `398 ms` (TypeScript `7.0.2` / `tsgo`-compatible static linting). |
| `bun audit` | PASS | `No vulnerabilities found (checked 370 packages)`. |
| Browser-safety check (`src/`, excl. `*.test.ts`) | PASS | Zero `node:crypto` or `crypto` imports in non-test `src/` (doc comment only in `src/lib/contentHash.ts:3`). |
| Baseline `npx tsx --test --test-reporter=spec src/lib/*.test.ts` | PASS | **`368` tests, `70` suites, `368` pass, `0` fail, `0` skipped** (`58,217.59 ms`). Confirmed ECB assertions pass (`masterDevUpgrades.test.ts` line 684, `prodReadinessPatch1.test.ts` line 3625). |
| `npx tsx --test --test-reporter=spec src/lib/masterDevUpgrades.test.ts` | PASS | **`8/8` pass** (`4,509.08 ms`), incl. `Cache-Control: no-store`, corrupt WAV zero temp-dir leak, dot-segment auth guard, ECB default visibility, modal title, AntD v6 `Space`, and `Dockerfile` frozen lockfile. |
| Post-edit `npx tsx --test --test-reporter=spec src/lib/*.test.ts` | PASS w/ flake note | `369` tests, `70` suites, **`365` pass, `0` fail, `4` cancelled** (`Promise resolution is still pending` in `p3ContextLocalEnginesAndRetention.test.ts`). Re-running `p3ContextLocalEnginesAndRetention.test.ts` isolated passed **`5/5` (`0` fail, `0` cancelled)**. |
| `node scripts/e2e-playwright.mjs` (`npm run test:e2e`) | PASS | **`17 passed, 0 skipped, 0 failed`** (`StartPage`, Editor canvas, Script edit, `ReplaceMedia`/DVIDS truthfulness, ECB panel click w/ fixture, real browser→server MP3 `15,597 B`, `EditConfig`, Export modal, `/ui-lab`, and `Auth A`–`Auth H` against isolated `STUDIO_ACCESS_TOKEN` server). |
| `npm run smoke` | PASS | Exit `0` (`PRODUCTION SMOKE PASSED (ALL CHECKS GREEN)`): `3.00s` `-14.0 LUFS` transcode, metadata SSRF `403`, `/api/health` & `/api/ready` `200` (17 `providerStatuses`). |
| Dual-orientation + audio acceptance test (`ffprobe` + `ebur128`) | PASS | **WAV:** `192,044 B`, `48 kHz` mono PCM16, `2.00s`. **MP3:** `mp3`, `48 kHz` stereo, `2.04s`, `Cache-Control: no-store`, **`-14.2 LUFS`**. **MP4 9:16:** `540x960`, `h264`/`aac`, `3.00s`, **`-14.0 LUFS`**. **MP4 16:9:** `960x540`, `h264`/`aac`, `3.00s`, **`-14.0 LUFS`**. |
| Entity Vault XML/SVG check (`python3`) | PASS | `8/8` SVGs valid `1200x800`, zero `<script>`/`onload=` patterns. |
| `python3 -m pytest tests/` | BLOCKED | `No module named pytest` (`pip`, `fastapi`, `pydantic`, `httpx`, `uvicorn`, `yaml` absent). |
| `docker build` | BLOCKED | `docker` binary not installed in container. |

## Real vs Fixture Execution Transparency
- **Real services/binaries verified:** Chromium Playwright browser, Node HTTP server (`server.ts`), FFmpeg `4.4.2` (`libmp3lame`, `libx264`, `aac`, `loudnorm`, `ebur128`), `ffprobe`, `JSDOM`, `oxlint`, `STUDIO_ACCESS_TOKEN` enforcement.
- **Fixtures used:** ECB JSON response inside Playwright E2E (`page.route("**/api/finance/ecb**")`), synthetic sine-wave WAV & solid-color canvas for dual-orientation FFmpeg acceptance check.
- **Not runnable here:** Windows `FFmpeg 8.1.1`/`Node v25.4.0` (`R-01`), Python `pytest`, `docker build`, live keyed/external AI APIs.
