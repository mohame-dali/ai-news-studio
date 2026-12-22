# TEST_RESULTS.md — AI News Studio (`videofy-news-studio`)

**Date:** 2026-12-22 (Cycle 6 Final Verification)  
**Environment:** Linux `4.19.0-gvisor` x64 · Node `v22.24.0` · Bun `1.4.5` · FFmpeg `4.4.2` · Playwright Chromium `1247` · TypeScript `7.0.2`

## Verification Matrix (Cycle 6)

| Check | Exit | Result | Exact Cycle 6 Evidence |
|---|---|---|---|
| `npx tsc --noEmit` (`lint_applet`) | `0` | PASS | Clean TypeScript compilation across `src/`, `server/`, `server.ts`. |
| `npm run build` (`compile_applet`) | `0` | PASS | Clean `tsc && vite build` (`3,713` modules transformed in `1.70 s`; `dist/index.html` `1.97 kB`). |
| `npm run lint:oxlint -- --quiet` | `0` | PASS | **`0 errors`, `54 warnings`** (`197 files`; down from `60` mid-cycle warnings back to Cycle 5 baseline). |
| Full unit suite (`npx tsx --test src/lib/*.test.ts`) | `0` | PASS | **`391` tests, `74` suites, `391` pass, `0` fail, `0` cancelled, `0` skipped** (`87,879.9 ms`). |
| `src/lib/cycle6EditorialWorkflow.test.ts` | `0` | PASS | **`8/8` pass**: 5 epistemic categories & ungrounded numeric blocker, French abbreviation claim splitting & explicit scene attribution (no `"src-primary"` masking), 10-field media provenance + `extractMediaProvenanceSummary().tenFieldRecord`, replacement non-inheritance rules, `editorialGate` + `exportBlockers` wiring (`factual_unverified`), JSON save/reload persistence & post-edit approval invalidation, pre-Cycle-5 backward compatibility, and all 6 `CYCLE5_PRODUCTION_DATASET` scenarios + monotonic SRT/VTT (no `[phonetic]` tags) + 10x 30-scene performance check. |
| `src/lib/cycle5EditorialPipeline.test.ts` | `0` | PASS | Included in `74`-suite green run. |
| `src/lib/cycle4ReadinessAndExtraction.test.ts` | `0` | PASS | Included in `74`-suite green run. |
| `src/lib/cycle3SecurityRegressions.test.ts` | `0` | PASS | Included in `74`-suite green run. |
| `node scripts/e2e-playwright.mjs` (`npm run test:e2e`) | `0` | PASS | **`20 passed, 2 skipped, 0 failed` (22 total)**: all 17 original tests PASS (including `Auth A`–`Auth H`); `C6-1`, `C6-4`, `C6-5` PASS; `C6-2` & `C6-3` skipped because the default demo project view had no visible segment media panel button matching those selectors. |
| `npm run smoke` | `0` | PASS | `dist/index.html`, FFmpeg `4.4.2`, `3.00 s` synthetic transcode **`-14.0 LUFS`**, temp cleanup `removed`, SSRF guard, `/api/health` & `/api/ready` `200`, metadata SSRF `403`. |
| Leftover temp dirs (`ls -d /tmp/ainews-*`) | `0` | PASS | **`0`** (`NO_LEFTOVER_TMP_DIRS`). |
| `bun audit` | `0` | PASS | `No vulnerabilities found (checked 370 packages)`. |
| Real Windows Host (`R-01`) | N/A | **BLOCKED** | Linux container only (`scripts/validate-windows.ps1` delivered in Cycle 4). |
| `docker build` | N/A | **BLOCKED** | No Docker daemon installed. |
| Python `pytest tests/` (`P1-PY`) | N/A | **BLOCKED** | Python `3.11.2`; no `pip`/`pytest`/FastAPI deps. |
