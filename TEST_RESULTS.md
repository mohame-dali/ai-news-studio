# TEST_RESULTS.md — AI News Studio (`videofy-news-studio`)

All commands executed on **Linux `4.19.0-gvisor` x64 · Node `v22.24.0` · Bun `1.4.5` · FFmpeg `4.4.2`**.

| Command | Result | Details |
|---|---|---|
| `bun remove cheerio && bun audit` | **PASS** | `No vulnerabilities found (checked 350 packages)` (down from `1` high + `3` moderate). |
| `npx tsc --noEmit` | **PASS** | Exit `0` (`TSC_OK`, strict TypeScript clean). |
| `npm run build` | **PASS** | Exit `0` (`✓ 3711 modules transformed`, `✓ built in 2.29s`). |
| Runtime cycle scan (`node -e`) | **PASS** | `RUNTIME_CYCLES: 0 []` (resolved `mediaIntelligence.ts` ↔ `visualRanker.ts`). |
| `npx tsx --test --test-reporter=spec src/lib/*.test.ts` | **PASS** (after 1 expected assertion update) | Initial run: `367/368` pass (`70` suites, `74.2s`); sole failure was stale `prodReadinessPatch1.test.ts:230` asserting `ecb.implemented === false`. After updating assertion to `true`, `npx tsx --test --test-reporter=spec src/lib/prodReadinessPatch1.test.ts` passed `5/5` (`1196 ms`). |
| `node scripts/check-environment.js` | **PASS** | Reports Node `v22.24.0`, FFmpeg `4.4.2`, Edge TTS / Kokoro-82M config, Ollama offline status, and port `3000` busy (dev server running). |
| `npm run smoke` | **PASS** | Exit `0` (`PRODUCTION SMOKE PASSED (ALL CHECKS GREEN)`): offline FFmpeg `3.00s` transcode at `-14.0 LUFS`, metadata SSRF blocked (`403`), `/api/health` & `/api/ready` `200` with all 17 `providerStatuses`. |
| Final `compile_applet` & `lint_applet` (`tsc --noEmit`) | **PASS** | Build succeeded and linting completed with exit `0`. |
| Browser-safety check (`src/`, excluding `*.test.ts`) | **PASS** | Zero `node:crypto` or `crypto` imports in non-test `src/` (only a doc comment in `src/lib/contentHash.ts:3`). |

## Real-Service vs Mocked Test Notes
- **Real execution verified:** FFmpeg `libmp3lame` MP3 encoding + `ffprobe` validation in `POST /api/transcode/audio-mp3` (`masterDevUpgrades.test.ts`), FFmpeg `3.00s` H.264/AAC `-14.0 LUFS` transcode (`npm run smoke`), `JSDOM` HTML extraction, local HTTP `/api/ready` & `/api/scrape-url` security checks.
- **Not executable in this container:** Windows `FFmpeg 8.1.1` / `Node v25.4.0` (`R-01`), Playwright Chromium E2E (`R-04`), Python `pytest` (`No module named pytest`), live Ollama/Kokoro/keyed external APIs.
