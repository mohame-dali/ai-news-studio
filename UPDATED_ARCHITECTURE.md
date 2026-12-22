# UPDATED_ARCHITECTURE.md — AI News Studio (`videofy-news-studio`)

## Key Cycle 3 Architectural & Reliability Updates

1. **Bounded Request Fast-Fail (`server/security.ts`)**
   - `readBoundedBuffer()` now checks `headers['content-length']` prior to reading the socket stream, returning `PayloadTooLargeError` (`HTTP 413`) in `<15 ms` for oversized declared uploads (protecting MP3 `50 MB`, video `150 MB`, and Ollama `1 MB` limits from slow socket timeouts).

2. **Immediate Temp-Directory Cleanup (`server/handlers/transcodeHandler.ts`)**
   - `POST /api/transcode/audio-mp3` removes its `ainews-mp3-*` temp directory **before** sending the HTTP `200`/`500` response (with an idempotent fallback in `finally`), eliminating post-response cleanup lag (`IMMEDIATE_TMP_LEAK: 0`).

3. **Sandbox-Safe Auth Interceptor (`src/lib/studioApiClient.ts`)**
   - `installStudioAuthFetchInterceptor()` inspects property descriptors on `window` and handles getter-only own and prototype `fetch` properties via `Object.defineProperty`, degrading gracefully with a warning if non-configurable.

4. **Cross-Platform Environment Diagnostics (`scripts/check-environment.js`)**
   - Uses `execFileSync` (no shell parsing, safe for Windows paths with spaces), honors `process.env.FFMPEG_PATH`, and splits output on `/\r?\n/`.

5. **Python & Docker Boundaries**
   - Active Node.js production runtime (`server.ts`, `server/`, `src/`) has **zero** dependency on `api/` (FastAPI) or devDependencies. Only optional `server/scripts/kokoro_worker.py` uses Python when `KOKORO_PYTHON_PATH` is explicitly configured.
   - `.dockerignore` now excludes `.cache`; `Dockerfile` Stage 1 builds reproducibly from `bun.lock` (`oven/bun:1.4.5-slim --frozen-lockfile`).

6. **R-12 Safe Incremental Refactoring Candidates (Not Executed in Cycle 3)**
   - `transcodeHandler.ts` (`2,862 LOC`): isolate MP3 export handler (`mp3ExportHandler.ts`) and FFmpeg path/arg builders.
   - `scrapingHandler.ts` (`3,117 LOC`): split RSS feed manager from article Readability extraction and GDELT caching.
   - `mediaHandler.ts` (`5,610 LOC`): split provider adapters (Pexels/Unsplash/Pixabay/NASA/Europeana/Openverse/Wikimedia) from AI generation endpoints.
   - `articleGenerator.ts` (`4,633 LOC`) & `editorialIntelligence.ts` (`4,081 LOC`): isolate deterministic claim extraction and French scoring heuristics once dedicated golden fixtures exist.
