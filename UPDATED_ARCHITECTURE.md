# UPDATED_ARCHITECTURE.md — AI News Studio (`videofy-news-studio`)

## Cycle 4 Architectural, Operational & Modularity Updates

1. **Leaf Audio Transcode Handler (`R-12` First Extraction — `server/handlers/mp3ExportHandler.ts`)**
   - Extracted `POST /api/transcode/audio-mp3` (`231` LOC) cleanly from `server/handlers/transcodeHandler.ts` (`2,862` → `2,744` LOC).
   - Exports validated pure helpers (`resolveMp3BitrateKbps`, `isRiffWaveBuffer`, `buildMp3FfmpegArgs`) alongside `handleAudioMp3Export(req, res, url, deps)`.
   - Dependency direction is strictly one-way (`transcodeHandler.ts` → `mp3ExportHandler.ts`), introducing **`0` runtime circular dependencies** while preserving injected `activeCommandRunner` testing hooks, `-14 LUFS` `loudnorm`, NaN/Inf stereo fallback, `504` timeout cleanup, and pre-response `tempDir` removal.

2. **Operational Server Lifecycle & Port Validation (`server.ts`)**
   - `resolveListenPort(rawPort)` constrains `PORT` to valid integer bounds (`1..65535`, falling back to `3000`).
   - `createGracefulShutdownHandler(server, options)` guards against duplicate signals, logs graceful shutdown, awaits `shutdownKokoroWorkerForTesting()`, closes idle HTTP keep-alive sockets (`closeIdleConnections?.()`), closes the listening HTTP server cleanly, and arms an unref'd `5,000 ms` fallback timer (`closeAllConnections?.()`).
   - Wired via `process.once('SIGTERM', ...)` and `process.once('SIGINT', ...)` when running `server.ts` as entrypoint (including inside Docker containers).

3. **Docker Runtime & Cross-Platform Validation Boundaries**
   - Confirmed Stage 2 of `Dockerfile` (`node:22-bookworm-slim` + `CMD ["node", "server.ts"]`) requires zero `devDependencies` (`vite`, `typescript`, `tailwindcss`, `oxlint` remain Stage 1-only) while intentionally retaining `src/` for pure shared modules (`src/lib/exportAuthorization.ts`, `editorialGate.ts`, `renderedMedia.ts`, `scriptFingerprint.ts`, `sourceIntelligence.ts`, `src/types/index.ts`).
   - Added `scripts/validate-windows.ps1` (`118` LOC) to codify reproducible Windows 11 (`Node v25.4.0` + `FFmpeg 8.1.1`) build, audit, unit/E2E, server health/readiness, accented-path FFmpeg export, and clean termination checks.

4. **Remaining `R-12` Refactoring Candidates (Deferred Until Justified)**
   - `transcodeHandler.ts` (`2,744` LOC): ANFS binary parser / batch session store remain well-isolated; keep cohesive until batch/concat evolves.
   - `scrapingHandler.ts` (`3,117` LOC): split RSS feed manager from Readability extraction and GDELT caching only with dedicated mock/replay coverage.
   - `mediaHandler.ts` (`5,610` LOC): split stock provider adapters from AI image generation routes.
   - `articleGenerator.ts` (`4,633` LOC) & `editorialIntelligence.ts` (`4,081` LOC): split only after golden editorial fixtures cover all French heuristics.
