# COMPLETED_FEATURES.md — AI News Studio (`videofy-news-studio`)

All items with status **`COMPLETED`** (implemented and verified with real executions):

1. **Test Reliability & Clean Teardown (`P0-TEST`)** — Fixed HTTP keep-alive and Kokoro worker teardown races in `p3ContextLocalEnginesAndRetention.test.ts` and `masterDevUpgrades.test.ts`. Verified across `3/3` full runs (`370/370`×3) + final suite (**`374/374`, `0` fail, `0` cancelled**).
2. **Oxlint Static Quality (`P1-LINT`)** — Reduced warnings **`88` → `54` (`-38.6%`)** with **`0 errors`** across `189 files`. Zero non-React-Compiler warnings remain in production source code.
3. **Security Fast-Fail & Regression Suite (`P1-SEC`)** — `readBoundedBuffer()` rejects declared oversized payloads (`>50 MB`) in **`14.6 ms` (HTTP `413`)** instead of timing out at `330 s` (HTTP `408`). Verified `429` rate limit, zero secret leakage, HMAC signature/expiry/nonce-replay prevention, and immediate MP3 temp-dir cleanup (`IMMEDIATE_TMP_LEAK: 0`).
4. **Zero-Vulnerability HTML Parsing (`R-02`)** — `JSDOM` (`parse5@8.1.1`), `cheerio` removed. `bun audit`: `0` advisories (`370` packages).
5. **In-Memory Bearer Auth + Sandbox-Safe Interceptor (`R-03`)** — Handles getter-only own & prototype `window.fetch` descriptors without crashing preview iframes; dot-segment path normalization; cross-origin stripping; reload/logout wipe verified in Chromium.
6. **Playwright Chromium E2E (`R-04`)** — `scripts/e2e-playwright.mjs` (`npm run test:e2e`): **`17/17` pass**.
7. **Acyclic Media Rules (`R-05`)** — `src/lib/mediaDomainRules.ts`, `RUNTIME_CYCLES: 0 []`.
8. **ECB Data Portal Integration (`R-06`)** — Visible on default segments (`selectedType === "none"`); verified clicking `Charger BCE` (fixture) in Chromium.
9. **Structured `EditConfig` (`R-08`) & Interactive Offline Map (`R-08B`)** — Verified branding/audio/export controls and exact D3 Mercator click/drag pin editing.
10. **`/api/ready` 17-Provider Reporting (`R-09`)** — Verified `200` with strict credential-pair checks.
11. **Real FFmpeg MP3 Export (`R-10C`)** — `POST /api/transcode/audio-mp3`: `200 audio/mpeg`, `Cache-Control: no-store`, `48 kHz` stereo, `-14.2 LUFS`, `IMMEDIATE_TMP_LEAK: 0`.
