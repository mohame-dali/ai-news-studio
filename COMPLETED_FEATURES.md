# COMPLETED_FEATURES.md — AI News Studio (`videofy-news-studio`)

All items with status **`COMPLETED`** (implemented and verified with real executions through Cycle 4):

1. **Test Reliability & Clean Teardown (`P0-TEST`)** — Fixed HTTP keep-alive and Kokoro worker teardown races in `p3ContextLocalEnginesAndRetention.test.ts` and `masterDevUpgrades.test.ts`. Verified across Cycle 3 & Cycle 4 (`377/377`, `0` fail, `0` cancelled, `0` skipped).
2. **Oxlint Static Quality (`P1-LINT`)** — Reduced warnings **`88` → `54` (`-38.6%`)** with **`0 errors`** across `191 files` (including new Cycle 4 files with zero added warnings).
3. **Security Fast-Fail & Regression Suite (`P1-SEC`)** — `readBoundedBuffer()` rejects declared oversized payloads (`>50 MB`) with `HTTP 413`, enforces per-IP rate limits (`429`), zero secret leakage, HMAC signature/expiry/nonce-replay prevention, and immediate MP3 temp-dir cleanup (`0` leaks).
4. **Operational Readiness & Graceful Shutdown (`P1-OPS` — Cycle 4)** — Added `resolveListenPort()` (`1..65535` integer bounds) and idempotent `createGracefulShutdownHandler()` wired to `SIGTERM`/`SIGINT` in `server.ts` (closes idle HTTP connections, drains requests, shuts down Kokoro worker cleanly, exits `0` in `13.22 ms`).
5. **First Safe `R-12` Module Extraction (`mp3ExportHandler.ts` — Cycle 4)** — Extracted `POST /api/transcode/audio-mp3` into a zero-cycle leaf module (`server/handlers/mp3ExportHandler.ts`, `231` LOC), preserving bitrate allowlist (`192 kbps` default), RIFF/WAVE header validation, `-14 LUFS` loudnorm + NaN/Inf stereo fallback, `504` timeout, `Cache-Control: no-store`, and temp cleanup.
6. **Measured Performance & Concurrency Limits (`P2-PERF` — Cycle 4)** — Benchmarked cold server boot (`1,974 ms`), 50-segment timeline sync (`4.5 ms` for `225 s`), real `9:16` (`1080x1920`, `871 ms`, `-13.9 LUFS`) and `16:9` (`1920x1080`, `828 ms`, `-13.9 LUFS`) FFmpeg muxing, and `TRANSCODE_MAX_CONCURRENT=2` slot saturation (`[200, 200, 429, 429]`).
7. **Zero-Vulnerability HTML Parsing (`R-02`)** — `JSDOM` (`parse5@8.1.1`), `cheerio` removed. `bun audit`: `0` advisories (`370` packages).
8. **In-Memory Bearer Auth + Sandbox-Safe Interceptor (`R-03`)** — Handles getter-only own & prototype `window.fetch` descriptors without crashing preview iframes; dot-segment path normalization; cross-origin stripping; reload/logout wipe verified in Chromium (`Auth A`–`Auth H`).
9. **Playwright Chromium E2E (`R-04`)** — `scripts/e2e-playwright.mjs` (`npm run test:e2e`): **`17/17` pass**.
10. **Acyclic Media Rules (`R-05`)** — `src/lib/mediaDomainRules.ts`; zero cycles across all server modules (`0` new cycles from Cycle 4 extraction).
11. **ECB Data Portal Integration (`R-06`)** — Visible on default segments (`selectedType === "none"`); verified clicking `Charger BCE` (fixture) in Chromium.
12. **Structured `EditConfig` (`R-08`) & Interactive Offline Map (`R-08B`)** — Verified branding/audio/export controls and exact D3 Mercator click/drag pin editing.
13. **`/api/ready` 17-Provider Reporting (`R-09`)** — Verified `200` with explicit credential-pair checks.
14. **Real FFmpeg MP3 Export (`R-10C`)** — `POST /api/transcode/audio-mp3`: `200 audio/mpeg`, `Cache-Control: no-store`, `48 kHz` stereo, `-14.2 LUFS`, `0` leftover temp dirs.
