# AI News Studio — Production Runbook

This runbook covers baseline repository hygiene, startup/update/rollback procedures for **Windows** and **Linux/container**, live monitoring, disk hygiene, and the explicit post-launch roadmap gate.

---

## 1. Git Baseline Setup & Backup Strategy

1. **Initialize Git & verify secret exclusions** (if not yet under version control):
   ```bash
   git init -b main
   git check-ignore -v .env
   git check-ignore -v .env.production
   ```
   Confirm `git check-ignore` matches `.gitignore` before staging any files. Never commit `.env`, `.env.local`, or `.env.production`.

2. **Create initial baseline commit and release tag:**
   ```bash
   git status --short
   git add -A
   git commit -m "chore: production release baseline"
   git tag -a v1.0.0-prod -m "AI News Studio production baseline"
   ```

3. **Data & asset backup strategy:**
   - **Saved editions & editorial drafts:** Active editions live locally in browser `IndexedDB` + `localStorage`. Before major upgrades or browser resets, use **Sauvegarde JSON** in the editor (or the archive option in `DownloadModal`) to export portable `.json` project backups to a dedicated backup folder outside the repo.
   - **Local institutional entity vault (`public/assets/entities/`):** Version `public/assets/entities/manifest.json` and SVG/image assets in Git, and mirror `MEDIA_CACHE_DIR` / `MEDIASTACK_USAGE_FILE` / `NEWS_CUSTOM_SOURCES_FILE` if persisted outside the project directory.

---

## 2. Startup, Update & Rollback Workflows

### A. Windows Host (`scripts/start-prod.ps1`)

1. **First-time configuration:**
   ```powershell
   Copy-Item .env.example .env
   # Edit .env with your secret keys and set STUDIO_ACCESS_TOKEN / EXPORT_AUTH_SECRET
   # if HOST is exposed beyond 127.0.0.1.
   ```
2. **Start production server** (checks Node 20+, `.env`, `ffmpeg`, `ffprobe`; builds `dist/` if absent; runs `npm run smoke`; starts `node server.ts` with `NODE_ENV=production`):
   ```powershell
   .\scripts\start-prod.ps1
   ```
   Flags:
   - `-Rebuild` (or `--rebuild`): forces a fresh `npm run build` before smoke checks and launch.
   - `-SkipSmoke`: skips `npm run smoke` for fast restarts after verified builds.

3. **Update & rollback (Windows):**
   ```powershell
   # Update
   git tag -f pre-update-backup
   git pull --ff-only
   npm install
   .\scripts\start-prod.ps1 -Rebuild

   # Rollback
   git checkout pre-update-backup
   npm install
   .\scripts\start-prod.ps1 -Rebuild
   ```

### B. Linux Host / Docker Container

1. **Linux native launch:**
   ```bash
   cp .env.example .env   # Populate keys safely
   npm run build
   npm run smoke                     # Optional live check: npm run smoke:live
   NODE_ENV=production node server.ts
   ```

2. **Container build & run:**
   ```bash
   docker build -t ai-news-studio:prod .
   docker run -d --name ai-news-studio \
     --env-file .env \
     -p 127.0.0.1:3000:3000 \
     --restart unless-stopped \
     ai-news-studio:prod
   ```
   For container rollback, tag releases explicitly (`ai-news-studio:<git-sha>`) and re-run the prior verified image tag.

---

## 3. Monitoring & Operational Hygiene

### Health & Readiness Endpoints
- **Liveness (`GET /api/health`):** Returns `200` `{ ok: true, status: "ok", uptimeSec, timestamp }`. Used by Docker `HEALTHCHECK` and load balancers.
- **Readiness (`GET /api/ready`):** Returns `200` JSON summary covering `dist/index.html`, `dist/brand-logo.svg`, `ffmpeg`/`ffprobe` availability, Edge TTS / Kokoro-82M circuit-breaker states, sanitized `OLLAMA_BASE_URL`, and boolean configuration flags (zero secret values).

### Provider Quotas & Circuit Breakers
- **FreeNewsApi.io daily cap:** Controlled by `FREENEWSAPI_MAX_DAILY_REQUESTS` (default `4500/day`), throttled at `>= 550 ms` per request, and tracked via `GET /api/news/quota`. Searches use strict `in_title` tokens (`<= 5` tokens, zero 1-char tokens) and strip external publisher thumbnails (`P0-A`).
- **Edge TTS & Kokoro-82M:** Check `GET /api/tts/health` (include `Authorization: Bearer <STUDIO_ACCESS_TOKEN>` when `STUDIO_ACCESS_TOKEN` is enabled). Both Edge TTS and local `Kokoro-82M` enforce a `60 s` circuit breaker (`[TTS Handler]` logs failure metadata and the last `500` chars of sanitized `stderr` without dumping raw Python script source).
- **Smoke diagnostics:** Run `npm run smoke` (offline-safe) after every build or `npm run smoke:live` to verify live Ollama tags, Edge TTS TCP `443`, Kokoro-82M availability, and a single `FreeNewsApi.io` `in_title` probe.

### Temp Directory Hygiene (`%TEMP%\ainews-transcode-*` / `/tmp/ainews-transcode-*`)
- `server/handlers/transcodeHandler.ts` cleans up temporary directories automatically on completion, timeout (`120 s` `SIGTERM` -> `SIGKILL`), or error, and `scripts/smoke-production.mjs` removes `ainews-transcode-smoke-*` in `finally`.
- If the host loses power mid-render, sweep stale leftovers older than 24 hours:
  - **Windows PowerShell:**
    ```powershell
    Get-ChildItem "$env:TEMP\ainews-transcode-*" -Directory |
      Where-Object { $_.LastWriteTime -lt (Get-Date).AddHours(-24) } |
      Remove-Item -Recurse -Force
    ```
  - **Linux:**
    ```bash
    find /tmp -maxdepth 1 -type d -name 'ainews-transcode-*' -mtime +1 -exec rm -rf {} +
    ```

---

## 4. Post-Launch Gate (Deferred Backlog)

The following items are intentionally deferred past initial production launch and require dedicated verification before enabling in live editions:
1. **`DVIDS` media provider integration:** Add signed/allowlisted `api.dvidshub.net` client + SSRF host allowlisting and license verification gates (`P0-2`, `P0-A`).
2. **`ECB Data Portal` macro series integration:** Active backend route already exists (`server/handlers/financeHandler.ts`), while the client helper (`src/services/financeService.ts`) is currently unwired from the UI. Wiring requires deterministic E24 chart mapping (`P0-C`) and explicit HTTP status/error parsing alignment.
3. **Expand `public/assets/entities/manifest.json` beyond 8 entities:** Grow the offline-first institutional vault beyond the initial `8` entries (`elysee`, `assemblee-nationale`, `parlement-europeen`, `bce`, `tour-eiffel`, `onu`, `maison-blanche`, `nasa`) with verified CC0/Public Domain/CC BY provenance.
4. **Opt `animejs` motion presets into live broadcast templates:** After validating frame-accurate seek parity in `/ui-lab`, map deterministic `animejs` timeline wrappers into `renderFrameAtTime` (`P0-C`) without wall-clock `requestAnimationFrame` drift.
