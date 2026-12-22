# TEST_RESULTS.md — AI News Studio (`videofy-news-studio`)

**Environment:** Linux `4.19.0-gvisor` x64 · Node `v22.24.0` · Bun `1.4.5` · FFmpeg `4.4.2` · Playwright Chromium `1247`

| Check | Exit | Result | Exact Evidence |
|---|---|---|---|
| `npx tsc --noEmit` (`lint_applet`) | `0` | PASS | Clean TypeScript `7.0.2` compilation. |
| `npm run build` (`compile_applet`) | `0` | PASS | Production Vite + TS build succeeded. |
| `npm run lint:oxlint` | `0` | PASS | **`0 errors`, `54 warnings`** (`189 files`, `113 rules`, `523 ms`) — down from **`88` warnings (`-34`, `-38.6%`)**. |
| Full unit suite — Run 1 (default parallel) | `0` | PASS | **`370` tests, `70` suites, `370` pass, `0` fail, `0` cancelled, `0` skipped** (`58,173.19 ms`). |
| Full unit suite — Run 2 (default parallel) | `0` | PASS | **`370` tests, `70` suites, `370` pass, `0` fail, `0` cancelled, `0` skipped** (`58,239.92 ms`). |
| Full unit suite — Run 3 (`--test-concurrency=1`) | `0` | PASS | **`370` tests, `70` suites, `370` pass, `0` fail, `0` cancelled, `0` skipped** (`146,393.17 ms`). |
| Final full unit suite (incl. Cycle 3 security tests) | `0` | PASS | **`374` tests, `71` suites, `374` pass, `0` fail, `0` cancelled, `0` skipped** (`56,826.34 ms`). |
| `src/lib/cycle3SecurityRegressions.test.ts` | `0` | PASS | **`4/4` pass** (`1,413.94 ms`): `429` rate limit + zero secret leak, `413` declared `>50 MB` fast-fail (`14.6 ms` vs old `330 s` `408`), HMAC sig/secret/expiry/nonce-replay, Windows French concat path escaping. |
| `src/lib/masterDevUpgrades.test.ts` | `0` | PASS | **`9/9` pass** (incl. getter-only own, locked, and prototype `window.fetch` descriptors). |
| `node scripts/e2e-playwright.mjs` (`npm run test:e2e`) | `0` | PASS | **`17 passed, 0 skipped, 0 failed`** (`StartPage`, Editor, Script edit, DVIDS truthfulness, ECB fixture click, real browser→server MP3 `15,597 B`, `EditConfig`, Export modal, `/ui-lab`, `Auth A`–`Auth H`). |
| `npm run smoke` | `0` | PASS | `3.00s` `-14.0 LUFS` transcode, metadata SSRF `403`, `/api/health` & `/api/ready` `200` (17 `providerStatuses`). |
| `bun audit` | `0` | PASS | `No vulnerabilities found (checked 370 packages)` (`313 ms`). |
| `bun install --frozen-lockfile --dry-run` | `0` | PASS | Lockfile clean (`198 ms`). |
| `node scripts/check-environment.js` | `0` | PASS | Node `v22.24.0`, FFmpeg `4.4.2` (now honors `FFMPEG_PATH`), Edge TTS / Kokoro-82M. |
| MP3 Export + Immediate Cleanup | `0` | PASS | `200`, `mp3`, `48000 Hz`, `2ch`, `3.02s`, `Cache-Control: no-store`, **`-14.2 LUFS`**, **`IMMEDIATE_TMP_LEAK: 0`**. |
| `9:16` MP4 (`ffprobe` + `ebur128`) | `0` | PASS | `540x960`, `h264`/`aac`, `3.00s`, **`-14.0 LUFS`**. |
| `16:9` MP4 (`ffprobe` + `ebur128`) | `0` | PASS | `960x540`, `h264`/`aac`, `3.00s`, **`-14.0 LUFS`**. |
| Real Windows host (`R-01`) | N/A | BLOCKED | Linux container only. |
| `docker build` | N/A | BLOCKED | No Docker daemon installed. |
| Python `pytest tests/` | N/A | BLOCKED | Python `3.11.2`; no `pip`/`pytest`/FastAPI deps (`pyproject.toml` targets `3.12`). |
