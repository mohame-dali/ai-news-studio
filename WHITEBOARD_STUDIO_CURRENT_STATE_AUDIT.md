# Whiteboard Studio (Videofy / AI News Studio) — Complete Current-State Audit

**Audit Type:** Strictly Read-Only Technical & Functional Audit  
**Workspace Audited:** `/app/applet` (imported from `mohame-dali/ai-news-studio`)  
**Audit Date:** 2026-11-30  

---

## A. Executive Summary

Despite the prompt framing this repository as a **Whiteboard Studio**, static and runtime inspection of the entire codebase confirms that this project is **AI News Studio (`Videofy AI News Studio` / `videofy-minimal`)**—a French-localized short-form news-to-video generator—and **not** a whiteboard animation studio. **Zero** whiteboard-drawing capabilities exist in the repository: there is no SVG stroke path tracing, progressive drawing, hand-cursor animation, stroke timing, path direction, color reveal, image-to-whiteboard conversion, OpenCV (`cv2`), or `vtracer`.

Architecture-wise, the repository contains **two coexisting, disconnected stacks** plus **unused scaffolding**:
1. **Active Runtime Studio (Root `/src` + `/plugins` + `/vite.config.ts`)**: A Vite 8.3.5 + React 19.3.1 SPA on port `3000` backed by four Node/Vite dev-server middleware plugins (`/api/scrape-url`, `/api/fetch-rss`, `/api/news/sources`, `/api/news/trending`, `/api/tts`, `/api/media/*`, `/api/transcode`) and an `/api/ollama` HTTP proxy to `127.0.0.1:11434`. Preview runs via a custom React/DOM player (`VideofyPlayer.tsx`), and video export runs via **real-time HTML5 `<canvas>` + `MediaRecorder` capture (`videoExportRecorder.ts`)** followed by **server-side FFmpeg WebM-to-MP4 transcoding (`viteTranscodePlugin.ts`)**. This active path **does not use Remotion, Next.js, Python FastAPI, Piper TTS, or Kokoro TTS**.
2. **Legacy Upstream Monorepo (`/cms` + `/player` + `/api` + `/types` + `/fetchers`)**: The original Next.js 16 + `@videofy/player` (Remotion 4.0.433) + Python FastAPI (`videofy-minimal`, OpenAI + ElevenLabs + optional DETR hotspot detection) architecture. Neither `cms/node_modules`, `player/node_modules`, nor a Python `pytest` environment are installed here; the root app does not route to them.

**Can a user produce a complete video end-to-end without editing code today?**  
- **For the pre-loaded demo project (`arctic-climate-summit`) or manually pasted articles (if Ollama + internet for Edge-TTS + FFmpeg are available):** **Partially / Conditionally**, **except** users face a critical UI blocker if any external image has `licenseValidated !== true` (the segment rights toggle writes `segment.licenseValidated`, while `DownloadModal.tsx` checks `media.licenseValidated`), custom microphone recordings (`AudioRecorder`) are ignored by both preview and export, `OpenStreetMap` maps export only as static radar placeholders, and all AI generation/newsroom ranking fails when Ollama (`127.0.0.1:11434`) is offline.
- **For whiteboard animation, animated data charts/infographics, Piper/Kokoro local TTS, or Remotion headless rendering in the active app:** **No**—these are unimplemented (`MISSING`) or isolated in the unmounted legacy stack.

---

## B. Architecture Map

The repository splits into an **Active Vite + Node Middleware Studio** (port `3000`) and a **Legacy Upstream Monorepo** (`/cms`, `/player`, `/api`, `/fetchers`), plus orphan scaffolding (`/drizzle`, `/supabase`, `src/ai-gateway.types.ts`, `src/lib/ollama.server.ts`).

```mermaid
flowchart TB
    subgraph Active["Active Root Application (Port 3000 - Vite 8.3.5 + React 19.3.1)"]
        UI_Start["StartPage.tsx<br/>Newsroom / URL / RSS / Manual"]
        UI_Edit["EditPage.tsx + EditorialWorkspace.tsx<br/>SegmentList, MediaAsset, EditConfig"]
        UI_Player["VideofyPlayer.tsx<br/>HTML/CSS Preview + MapComponent"]
        UI_Export["DownloadModal.tsx + videoExportRecorder.ts<br/>30 FPS Canvas + MediaRecorder + WebAudio"]
        State["Zustand (globalState.ts) + localStorage (storage.ts)"]

        UI_Start --> State
        State --> UI_Edit
        UI_Edit --> UI_Player
        UI_Edit --> UI_Export
    end

    subgraph ViteServer["Vite Dev/Middleware Plugins (plugins/*.ts)"]
        P_Scrape["viteScrapingPlugin.ts<br/>/api/scrape-url, /api/fetch-rss,<br/>/api/news/sources, /api/news/trending"]
        P_TTS["viteTtsPlugin.ts<br/>/api/tts, /api/tts/voices, /api/tts/health<br/>(msedge-tts -> Edge Neural Voices)"]
        P_Media["viteMediaPlugin.ts<br/>/api/media/openverse, /api/media/wikimedia"]
        P_Trans["viteTranscodePlugin.ts<br/>/api/transcode (ffmpeg + ffprobe)"]
        P_Ollama["vite.config.ts proxy<br/>/api/ollama -> 127.0.0.1:11434"]
    end

    UI_Start -->|HTTP| P_Scrape
    UI_Start -->|HTTP| P_Ollama
    UI_Edit -->|HTTP| P_Media
    UI_Player -->|HTTP| P_TTS
    UI_Export -->|HTTP| P_TTS
    UI_Export -->|POST WebM/MP4| P_Trans
    UI_Export -->|TikTok Metadata| P_Ollama

    subgraph External["External / Local Runtime Dependencies"]
        Ext_Ollama["Local Ollama Server (:11434)<br/>CURRENTLY OFFLINE in audit env"]
        Ext_Edge["Microsoft Edge TTS Cloud<br/>(via msedge-tts)"]
        Ext_FFmpeg["System FFmpeg 4.4.2 & ffprobe<br/>PRESENT in /usr/bin"]
        Ext_Web["Public RSS / News URLs /<br/>Wikimedia / Openverse / OSM"]
    end

    P_Ollama -.-> Ext_Ollama
    P_TTS --> Ext_Edge
    P_Trans --> Ext_FFmpeg
    P_Scrape --> Ext_Web
    P_Media --> Ext_Web

    subgraph Legacy["Legacy Upstream Monorepo (Not Wired to Root Port 3000)"]
        L_CMS["cms/ (Next.js 16)<br/>src/app/api/render/local/route.ts<br/>src/lib/remotionRender.ts"]
        L_Player["player/ (@videofy/player)<br/>Remotion 4.0.433 + MapLibre GL<br/>Intro/Outro/Wipe WebM + Ken Burns"]
        L_API["api/ (Python 3.12 FastAPI :8001)<br/>OpenAI + ElevenLabs + DETR Hotspot"]
        L_Fetch["fetchers/ (Python CLI)<br/>web, reuters, ap"]

        L_CMS -->|Imports| L_Player
        L_CMS -->|HTTP :8001| L_API
        L_CMS -->|Spawns uv python| L_Fetch
    end
```

### Component Communication Summary
- **Frontend ↔ Active Plugins**: Same-origin HTTP calls on port `3000` handled by Express/Connect middleware inside `vite.config.ts` (`configureServer`). Note that `vite preview` (`npm run preview`) **only** mounts `vite.config.ts` plugins during `dev`, not production static builds unless separately served.
- **Persistence**: Active studio stores all projects/generations in browser `localStorage` (`videofy_generations`, `videofy_projects`) via `src/lib/storage.ts`. Legacy `api/` persists to filesystem directories under `/projects/<projectId>/`.
- **Legacy vs Active Disconnection**: Root `/package.json` contains **no** `@remotion/*`, `next`, `maplibre-gl`, or `sharp` dependencies. `cms/node_modules`, `player/node_modules`, and Python `.venv`/`pytest` are not installed in this environment.

---

## C. Feature Status Matrix

Status taxonomy:
- **`WORKING`**: Implemented end-to-end and verified functional in code (plus runtime checks where noted).
- **`PARTIAL`**: Implemented in part, constrained by missing integrations, mismatched bindings, or degraded fallbacks.
- **`EXPERIMENTAL`**: Stubbed, prototype-grade, or present only in optional/disconnected codepaths.
- **`MISSING`**: Absent from both the active app and legacy stack.
- **`UNVERIFIED`**: Implemented in code, but relies on external/uninstalled runtime (e.g., running Ollama, ElevenLabs, Remotion/Chromium, or PyTorch) not executed in this read-only audit.

### 1. Script & Editorial System

| Feature | Status | Relevant Files | Evidence | Limitations |
|---|---|---|---|---|
| **Topic / Newsroom Ingestion (RSS + URL + Manual)** | `WORKING` (RSS/Manual/Allowed URLs) / `PARTIAL` (AP/Reuters) | `plugins/viteScrapingPlugin.ts`, `src/lib/newsroom.ts`, `src/components/StartPage/StartPage.tsx`, `src/config/newsSources.json` | SSRF-guarded URL/RSS fetchers (`ipaddr.js`, DNS checks, Mozilla Readability + Cheerio). Manual paste works offline. | Non-HTTPS or private IPs blocked; non-allowlisted custom RSS domains restricted by `newsroom.ts`; AP/Reuters `StartPage` options are mapped in UI, while `fetchers/ap` & `fetchers/reuters` are legacy Python scripts unused by root app. |
| **AI Script Generation (Ollama)** | `UNVERIFIED` (code complete, Ollama offline) | `src/services/ollamaClient.ts`, `src/lib/articleGenerator.ts`, `src/lib/sectionedScript.ts`, `vite.config.ts` | `check-environment.js` confirmed port `11434` is unreachable. `generateArticleScript` calls `/api/ollama/generate`. | Hard failure if Ollama is not running locally (or `OLLAMA_BASE_URL` unset). `rankNewsWithOllama` calls `assertOllamaRunning()` and rethrows before reaching `fallbackRanking()`, breaking newsroom AI ranking offline. |
| **Section Breakdown & Duration Presets** | `PARTIAL` | `src/lib/constants.ts`, `src/lib/articleGenerator.ts`, `src/lib/sectionedScript.ts`, `src/lib/manuscriptProcessor.ts` | `DURATION_PRESETS` defines `court` (30s), `standard` (60s), `long` (120s) and `sectionedScript.ts` implements 5-section generation (`accroche`, `contexte`, `faits_cles`, `impact`, `suite`). | Active UI path (`articleGenerator.ts` → `generateArticleScript`) hardcodes 4 fixed sections (omits `contexte`), produces ~1 sentence/section regardless of `court`/`standard`/`long`, and `manuscriptProcessor.ts` ignores `durationOption` and recalculates `Math.max(3.0, words * 0.42)` + `0.3`s pause. `sectionedScript.ts` is not wired to `StartPage.tsx`. |
| **Language Support** | `PARTIAL` | `src/lib/i18n.ts`, `brands/french-news.json`, `brands/default.json`, `plugins/viteTtsPlugin.ts` | Root UI is 100% French (`fr` dictionary), Edge-TTS exposes 4 French voices (`fr-FR-*`). | Hardcoded French UI & voiceover (`"fr-FR-DeniseNeural"` hardcoded in `VideofyPlayer.tsx`, `DownloadModal.tsx`, `videoExportRecorder.ts`). English/Norwegian support only exists in legacy `brands/default.json` & `cms/`. |
| **Script Editing, Reordering & Regeneration** | `WORKING` | `src/components/EditPage/EditPage.tsx`, `SegmentList.tsx`, `Segment.tsx`, `SortableTabs.tsx` | Ant Design `Form.List` + `@dnd-kit` drag-and-drop segment/tab reordering, add/duplicate/delete, mood/placement/camera/graphicMode selectors, `[phonetic]` hints. | Editing script invalidates editorial approval via fingerprint (`scriptFingerprint.ts`), which works, but requires re-clicking preview update (`processManuscript`) and re-approving before export. |
| **Editorial Fact-Check & Approval Workflow** | `WORKING` | `src/components/EditPage/EditorialWorkspace.tsx`, `src/lib/editorialVerifier.ts`, `src/lib/editorialCompliance.ts` | Split-screen read-only source dispatch vs script editor; deterministic cross-check for digits, French number words, months, years, and `« quotes »`; mandatory human visa modal + revision log. | Heuristic string matching only (does not normalize formatted numbers like `1 000` vs `1000` or detect paraphrased errors); disclaimer notes human verification is mandatory. |
| **Project Persistence (`localStorage`)** | `PARTIAL` | `src/lib/storage.ts`, `src/state/globalState.ts` | Saves/loads `GenerationRecord` in `localStorage` (`videofy_generations`, `videofy_projects`). | Browser-local only (cleared with browser cache, ~5–10MB quota); **`getGeneration(unknownId)` silently returns `all[keys[0]]` instead of `null`** (`storage.ts:126-127`). Custom mic `blob:` URLs do not survive page reloads. |

### 2. Voice & Audio

| Feature | Status | Relevant Files | Evidence | Limitations |
|---|---|---|---|---|
| **Edge-TTS Synthesis (`msedge-tts`)** | `WORKING` (requires Microsoft Edge TTS network access) | `plugins/viteTtsPlugin.ts`, `src/services/ttsService.ts` | `viteTtsPlugin.ts` synthesizes `audio-24khz-48kbitrate-mono-mp3` + JSON `wordBoundaries` (`offsetSec`, `durationSec`) via `msedge-tts` (`^2.1.1`) and caches in memory. `/api/tts/health` returns HTTP 200. | Exposes 4 French voices (`Denise`, `Henri`, `Eloise`, `Remy`), **but all callers hardcode `"fr-FR-DeniseNeural"`**, ignoring `config.people.default.voice` and `/api/tts/voices`. Requires internet access to Microsoft servers. |
| **Piper TTS (Local Offline TTS)** | `MISSING` | `src/lib/constants.ts:435`, `scripts/check-environment.js:84-96`, `brands/french-news.json:21` | `buildDefaultConfig` sets `audio.tts: "piper"` and `check-environment.js` checks `which piper`, **but no Piper execution, spawn, ONNX loader, or API exists anywhere in `plugins/` or `src/`**. `piper` binary is absent from `$PATH`. | Misleading config/diagnostic only; Piper is completely unintegrated. |
| **Kokoro TTS** | `MISSING` | Repo-wide grep | Zero matches for `kokoro` across the entire repository. | Not implemented. |
| **ElevenLabs TTS (Legacy Python API)** | `UNVERIFIED` | `api/tts_service.py`, `api/pipeline.py`, `tests/test_tts_service.py` | `ElevenLabsService` implemented with `eleven_turbo_v2_5` + FFmpeg silence/concat (`mp3_44100_128`). | Isolated to legacy Python backend (`:8001`), inactive in root Vite app, requires `ELEVENLABS_API_KEY`. |
| **Custom Microphone Recording** | `PARTIAL` (Broken in Playback/Export) | `src/components/AudioRecorder/AudioRecorder.tsx`, `Segment.tsx`, `VideofyPlayer.tsx`, `videoExportRecorder.ts` | `AudioRecorder` captures `audio/webm` via `MediaRecorder` and saves `{ src: URL.createObjectURL(blob), length }` into form field `customAudio`. | **Broken wiring in active app:** neither `VideofyPlayer.tsx` nor `videoExportRecorder.ts` reads `segment.customAudio`—both always synthesize Edge-TTS! Also `length` is miscalculated as `Math.round(audioBlob.size / 1000)` (kilobytes, not seconds!), and `blob:` URLs expire on reload. (Only legacy `player/` reads `customAudio`.) |
| **Audio/Scene Sync & Word Highlighting** | `WORKING` | `src/components/Player/VideofyPlayer.tsx`, `src/services/videoExportRecorder.ts`, `src/lib/wordHighlight.ts` | Preview uses `<audio>` narration clock (`audioClockTime`) driving word-by-word yellow highlighting (`#FFE500` / `#facc15`). Export schedules decoded `AudioBuffer`s on Web Audio API timeline and syncs canvas frames. | If segment TTS duration exceeds `(segment.end - segment.start)` heuristic (`words * 0.42`), audio can be clipped/overlapped in export because segment durations are estimated before TTS synthesis (`manuscriptProcessor.ts`), though `DownloadModal` pre-fetches TTS separately without updating `segment.end`. |
| **Audio Processing & Loudness Normalization** | `WORKING` (on Export) / `PARTIAL` (Preview) | `plugins/viteTranscodePlugin.ts`, `src/lib/audioDucking.ts`, `src/services/videoExportRecorder.ts` | Export transcode applies FFmpeg `-af loudnorm=I=-16:TP=-1.5:LRA=11` and AAC 192kHz/48kHz (`viteTranscodePlugin.ts:87`). `videoExportRecorder.ts` & `audioDucking.ts` duck background music (`0.15` during voice, `0.5` restore). | `VideofyPlayer.tsx` wires a Web Audio `GainNode` for music, though ducking depends on cross-origin CORS of `playerConfig.backgroundMusic` URLs. |
| **Background Music & Sound Effects** | `PARTIAL` | `src/components/Player/VideofyPlayer.tsx`, `src/services/videoExportRecorder.ts`, `brands/french-news.json` | Background music looping + volume ducking supported via `playerConfig.backgroundMusic`. | **Zero sound effects (SFX)** library or triggers exist. Default `french-news.json` points to an external URL (`actions.google.com/.../rain_heavy.ogg`); `VideofyPlayer` fetches external MP3/OGG with `crossOrigin="anonymous"` which fails if server lacks CORS. |

### 3. Visual Asset Generation & Management

| Feature | Status | Relevant Files | Evidence | Limitations |
|---|---|---|---|---|
| **AI Image Generation** | `MISSING` | `src/generated/ai-gateway/models.d.ts` (unused) | No runtime image generation UI, API route, or call exists (`models.d.ts` is an unused scaffold type file). | Cannot generate images from prompts. |
| **Image Importing (Article Scraping + Local Upload)** | `PARTIAL` | `plugins/viteScrapingPlugin.ts`, `src/components/EditPage/EditImage.tsx`, `src/components/EditPage/EditConfig.tsx` | Article scraper extracts images (`og:image`, `<img>`, `<video>`). `EditImage.tsx` lets users upload a local image as a `data:` base64 URL or paste an image URL. | **Broken in `EditConfig.tsx:107-111`**: the Brand Assets Library "Upload" button shows a fake success toast and returns `false` without storing or uploading the file anywhere! |
| **Stock Media Search (Wikimedia Commons & Openverse)** | `WORKING` | `plugins/viteMediaPlugin.ts`, `src/services/mediaService.ts`, `src/components/EditPage/ReplaceMedia.tsx` | Live API proxies to Openverse (`/api/media/openverse`) and Wikimedia Commons (`/api/media/wikimedia`) returning CC license metadata, author, and dimensions. | UI (`ReplaceMedia.tsx`) only calls `searchWikimediaMedia`; `searchOpenverseMedia` in `mediaService.ts` is unused by the UI! External CDN URLs can trigger Canvas CORS issues if `crossOrigin="anonymous"` fails and falls back without CORS (tainting Canvas -> `captureStream` security risk). |
| **SVG Illustrations / Icons / 2D Characters / Asset Libraries** | `MISSING` (Characters/SVG/Icons) / `PARTIAL` (Brand Assets) | `public/assets/`, `public/brand_assets/`, `public/intro_outro_wipes/`, `src/components/EditPage/EditConfig.tsx` | Only `logo.svg`, `vs-logo.svg`, `voice-sample.wav`, and 6 `.webm` intro/outro/wipe files exist in `public/`. | No SVG illustration library, icon picker, 2D character library, or background template gallery exists. `EditConfig` asset list is hardcoded `sampleAssets`. |
| **Image Processing (Crop, Focal Hotspot, RGPD Blur)** | `WORKING` | `src/components/EditPage/EditImage.tsx`, `src/lib/renderedMedia.ts`, `VideofyPlayer.tsx`, `videoExportRecorder.ts` | `react-image-crop` (`^11.1.2`) defines focal hotspots (`hotspot`) and RGPD blur boxes (`blurRegions` validated 0..1); rendered via CSS `backdropFilter: blur(14px)` in preview and `ctx.filter = "blur(18px)"` in Canvas export. | No automated face/plate detection in active app (legacy `api/hotspot_worker.py` has optional HuggingFace `sch-ai/detr-hotspot` object detection, disabled without PyTorch). |
| **Background Removal** | `MISSING` | Repo-wide grep | No background-removal library (`rembg`, `@imgly/background-removal`, alpha segmentation, etc.) exists anywhere. | Not implemented. |

### 4. Whiteboard Animation

| Feature | Status | Relevant Files | Evidence | Limitations |
|---|---|---|---|---|
| **SVG Path Tracing** | `MISSING` | Codebase-wide grep | Zero SVG path/stroke (`stroke-dasharray`, `stroke-dashoffset`, `getTotalLength`) animation code anywhere. | Not implemented. |
| **Progressive Drawing / Hand Animation / Stroke Timing / Path Direction / Color Reveal** | `MISSING` | Codebase-wide grep | Zero canvas/SVG drawing-progress, hand/pen sprite overlay, stroke-order, or color-fill reveal implementations. | Not implemented. |
| **Image-to-Whiteboard Conversion (OpenCV / vtracer)** | `MISSING` | `pyproject.toml`, `package.json`, `api/`, `src/` | Zero references to `whiteboard`, `vtracer`, `opencv`, or `cv2` anywhere in repo. | Not implemented. |
| **Scene Transitions & Per-Scene Animation Settings** | `PARTIAL` (Non-Whiteboard) | `src/lib/constants.ts`, `Segment.tsx`, `VideofyPlayer.tsx`, `player/src/Sequence/Assets/Wipe.tsx` | Per-segment settings exist for Ken Burns `cameraMovement` (11 presets), `mood` (6 presets), `style` (`top`/`middle`/`bottom`), and `graphicMode` (`auto`/`none`/`number`/`quote`/`map`). | Active Vite app cuts abruptly between segments (**no crossfades or `.webm` wipe transitions rendered**). Legacy Remotion `player/` renders `.webm` intro/outro/wipe sequences between articles, not between segments. |

### 5. Motion Graphics & Infographics

| Feature | Status | Relevant Files | Evidence | Limitations |
|---|---|---|---|---|
| **Animated Charts / Bar & Line Graphs / Comparisons / Timelines** | `MISSING` | `package.json`, `src/`, `player/` | No charting/animation library (`recharts`, `d3`, `chart.js`, `echarts`, `gsap`, `lottie`) or custom SVG/Canvas graph renderer exists. | Not implemented. |
| **Statistics & Numerical Cards** | `PARTIAL` (Static Number Extraction, No Count-Up) | `VideofyPlayer.tsx:490-523`, `videoExportRecorder.ts`, `src/lib/renderedMedia.ts:44-46` | `graphicMode === "number"` (or `"auto"` with regex number match) renders a styled yellow hero stat (`84px` / scaled canvas text + glow/pulse) extracted from segment text. | **Not an animated numerical counter** (no `0 → N` interpolation); shows only a single regex-matched value (`getNumberCardValue`) with static caption. |
| **Maps** | `PARTIAL` | `src/components/Map/MapComponent.tsx`, `EditMap.tsx`, `videoExportRecorder.ts:787-817`, `player/src/Components/Map/MapComponent.tsx` | Preview uses an OpenStreetMap `<iframe>` (`MapComponent.tsx`); `EditMap.tsx` edits lat/lon/zoom. Legacy `player/` uses `maplibre-gl` with animated zoom/bearing easeTo. | **Critical Export Gap:** Active `videoExportRecorder.ts:787-817` cannot draw cross-origin OSM iframes onto Canvas, so **exported MP4 videos replace maps with static concentric blue radar circles + `"📍 REPÈRE GÉOGRAPHIQUE"` text + coordinates**. |
| **Labels, Attribution Badges & Callouts** | `PARTIAL` | `VideofyPlayer.tsx:682-712`, `videoExportRecorder.ts:879-1021` | Renders bottom/middle/top text cartouches, top segment progress bars, brand logo, and top-left legal credit badge (`Photo/Vidéo : Author · License · Source`). | **Note bug:** `videoExportRecorder.ts:984` only draws the legal credit badge when `effectiveGraphicMode === "none"`; no leader-line callouts, arrows, or annotations exist. |
| **Animated Text (Word-Level Highlighting)** | `WORKING` | `src/lib/wordHighlight.ts`, `src/config/motionConfig.ts`, `VideofyPlayer.tsx`, `videoExportRecorder.ts` | Highlights the active spoken word in `#FFE500`/`#facc15` synchronized to Edge-TTS `wordBoundaries` (or character-proportional fallback) with safe-zone fitting (`motionConfig.ts`). | `VideofyPlayer.tsx` ignores `motionConfig.presets` (`Actu` pop scale / `Sobre` / `Mouvement réduit`) during playback—it uses a single hardcoded yellow span style; Canvas export also ignores `popScale` animation and `motionConfig.presets`. |
| **2D Characters** | `MISSING` | Codebase-wide grep | Zero character rigs, avatars, SVG characters, or Lottie/Rive assets. | Not implemented. |
| **Cinematic Transitions (`.webm` Intro/Outro/Wipes)** | `EXPERIMENTAL` (Legacy Remotion only; `MISSING` in active Vite export) | `public/intro_outro_wipes/*.webm`, `player/src/Sequence/Assets/{Intro,Outro,Wipe}.tsx`, `brands/french-news.json` | 6 `.webm` files (`intro`, `outro`, `wipe-portrait`, `wipe-landscape`) exist in `/public/intro_outro_wipes` and `/intro_outro_wipes` and are mounted in legacy `player/src/ArticlesSeries.tsx`. | **Completely unused by active Vite `VideofyPlayer.tsx` and `videoExportRecorder.ts`**, even though `EditConfig.tsx` lists them as "Installed Assets". |

### 6. Rendering, Export & Reliability

| Feature | Status | Relevant Files | Evidence | Limitations |
|---|---|---|---|---|
| **Client-Side Canvas + FFmpeg MP4 Export** | `WORKING` (requires FFmpeg) | `src/services/videoExportRecorder.ts`, `plugins/viteTranscodePlugin.ts`, `src/components/EditPage/Preview/DownloadModal.tsx` | Renders 1080×1920 or 1920×1080 @ 30 FPS (`canvas.captureStream(30)`), mixes WebAudio TTS + ducked music into `MediaRecorder`, then POSTs to `/api/transcode` for `libx264` + `aac` + `loudnorm` + `ffprobe` duration check (`<= 0.5s` drift). | **Real-time capture** (`requestAnimationFrame` / `setTimeout` loop = 1× video duration); backgrounding/minimizing browser tab pauses/corrupts `rAF` timing; fails completely if FFmpeg is missing or `probe.duration` drifts `> 0.5s`; hardcoded `fr-FR-DeniseNeural` TTS; ignores `customAudio`. |
| **Remotion Preview & Headless Server Render** | `UNVERIFIED` / Disconnected Legacy | `player/src/RemotionRoot.tsx`, `cms/src/lib/remotionRender.ts`, `cms/src/app/api/render/local/route.ts` | Full Remotion 4.0.433 composition (`ArticlesSeries`, 25 FPS) + Next.js server-side `@remotion/renderer` (`renderMedia`) exist in `/cms` and `/player`. | **Not connected to root Vite studio**; `cms/node_modules` and `player/node_modules` are not installed. |
| **Rights Certification Export Gate** | `PARTIAL` (Bugged UI Binding) | `src/components/EditPage/Segment.tsx:176`, `DownloadModal.tsx:100-121`, `src/lib/renderedMedia.ts` | Blocks video/audio export if any rendered `media.licenseValidated !== true`, and generates legal/RGPD JSON audit log (`exportRightsAuditLog`). | **UI Bug:** `Segment.tsx` Switch toggles `segment.licenseValidated`, **not `segment.mainMedia.licenseValidated`**, so users cannot unblock external media using the segment card switch—only by replacing media via Wikimedia search (`ReplaceMedia.tsx`). |
| **TikTok SEO Metadata Generation** | `UNVERIFIED` (requires Ollama) | `DownloadModal.tsx`, `src/services/ollamaClient.ts`, `src/config/seoConfig.ts` | Generates structured title, caption, and hashtags with banned-phrase checks (`seoConfig.ts`). | Fails when Ollama (`:11434`) is offline. |

---

## D. Complete Production Workflow (10-Step Trace)

Below is the exact end-to-end execution path in the **active root application** (`src/` + `plugins/`):

| Step | Action | Handling Module(s) | Status | Works in Practice vs UI-Only | Limitations / Failures |
|---|---|---|---|---|---|
| **1. Launching the application** | User opens `http://127.0.0.1:3000/` | `vite.config.ts`, `src/main.tsx`, `src/App.tsx` | **Implemented** | **Works.** Vite serves React SPA with `ConfigProvider` (Ant Design v6) and routes `/` and `/:generationId`. | Only runs full backend plugins under `vite` dev server (`npm run dev`), not `vite preview` static mode. |
| **2. Creating a project** | Click a preconfigured topic, paste text, fetch URL/RSS, or use demo story | `StartPage.tsx`, `src/lib/storage.ts`, `src/state/globalState.ts` | **Implemented** | **Works** for demo/manual/RSS; generates `gen-${Date.now()}` ID and saves to `localStorage`. | Projects live only in browser `localStorage`; opening `/some-missing-id` silently loads the first saved project (`storage.ts:126-127`). |
| **3. Entering or importing a topic** | Select source (`web`, `rss`, `manual`, `reuters`, `ap`) or pick a newsroom card | `StartPage.tsx`, `viteScrapingPlugin.ts`, `src/lib/newsroom.ts` | **Partial** | **RSS & Web URL scraping work** (subject to HTTPS + SSRF/allowlist rules); **Manual paste works**. `reuters`/`ap` in `StartPage` rely on manual keywords/URL or `web` scraping, not the Python `fetchers/`. Newsroom AI ranking **fails when Ollama is offline** (`ollamaClient.ts:573`). | Non-allowlisted custom RSS feeds are rejected by `newsroom.ts`; scraping many French sites (e.g., `france24.com`, paywalls) hits HTTP 403/bot blocks. |
| **4. Generating or editing a script** | AI turns article into 4 segments; user edits in `EditorialWorkspace` / `SegmentList` | `articleGenerator.ts`, `ollamaClient.ts`, `EditPage.tsx`, `EditorialWorkspace.tsx`, `Segment.tsx` | **Partial** | **Editing & fact-check UI work.** **AI script generation fails if Ollama (`:11434`) is offline**; demo project `arctic-climate-summit` works out-of-the-box without Ollama. | `articleGenerator.ts` ignores `court`/`standard`/`long` section budgets (always 4 sections) and `manuscriptProcessor.ts` recalculates durations heuristically (`words * 0.42`). Must manually run Editorial Approval modal before export. |
| **5. Generating narration** | Voiceover synthesis or custom mic recording | `viteTtsPlugin.ts`, `ttsService.ts`, `AudioRecorder.tsx`, `VideofyPlayer.tsx` | **Partial** | **Edge-TTS (`fr-FR-DeniseNeural`) works** when online (`msedge-tts`). **Custom mic recording (`AudioRecorder`) only plays inside the segment card button—it is ignored by Player & Export.** **Piper & Kokoro do not exist.** | Voice selector in `EditConfig` / `brands/*.json` is ignored (always `fr-FR-DeniseNeural`). Mic recording `length` stores KB instead of seconds and breaks on page reload (`blob:` URL). |
| **6. Creating or selecting visual assets** | Extract article media, search Wikimedia Commons, upload local image, or add map | `MediaAsset.tsx`, `ReplaceMedia.tsx`, `EditImage.tsx`, `EditVideo.tsx`, `EditMap.tsx`, `viteMediaPlugin.ts` | **Partial** | **Wikimedia search, URL import, local base64 image upload (in `EditImage`), crop hotspot, RGPD blur, and map coordinate editor work.** **Image generation, background removal, SVG/icon/character libraries, and `EditConfig` asset upload (`beforeUpload` fake toast) are missing/broken.** | Toggling "Licence certifiée" on `Segment.tsx` writes `segment.licenseValidated` instead of `mainMedia.licenseValidated`, failing to clear `DownloadModal`'s rights lock for non-Wikimedia external media. |
| **7. Building scenes** | Order segments, set mood/placement/camera/graphicMode, sync preview | `EditPage.tsx`, `SegmentList.tsx`, `manuscriptProcessor.ts` | **Implemented** | **Works.** Clicking "Actualiser la prévisualisation" runs `processManuscript()` and updates `processedManuscripts` + `localStorage`. | Multi-article tabs (`SortableTabs`, `AddFetchedArticle.tsx`) work for structure, though `AddFetchedArticle` requires Ollama to summarize new tabs. |
| **8. Animating scenes** | Preview Ken Burns pans/zooms, graphic cards, RGPD blurs, word highlights | `VideofyPlayer.tsx`, `wordHighlight.ts`, `motionConfig.ts` | **Partial** | **Ken Burns transforms, word-level yellow highlight, number/quote cards, OSM map iframe, and CSS blurs work in preview.** **Whiteboard animation, animated charts, timelines, 2D characters, and `.webm` wipes do not exist in active player.** | `VideofyPlayer.tsx` ignores `motionConfig.presets` (`Actu` pop / `Sobre` / `Mouvement réduit`). |
| **9. Rendering the video** | Click Export → Canvas + WebAudio real-time recording | `DownloadModal.tsx`, `videoExportRecorder.ts` | **Partial** | **Works for images/videos/text/Edge-TTS when FFmpeg + Edge-TTS are available and tab stays visible.** | **Real-time 1× speed**; breaks/stalls if tab is hidden; **OSM maps render as static radar circles**; `customAudio` ignored; `graphicMode` number/quote pages suppress legal badge; Edge-TTS is re-fetched per segment before recording without caching reuse. |
| **10. Final assembly and export** | Transcode recorded WebM to normalized MP4 and trigger browser download | `viteTranscodePlugin.ts`, `DownloadModal.tsx` | **Implemented** (Active FFmpeg path) | **Works when FFmpeg 4.4.2 + ffprobe are installed** (`libx264`, `aac`, `loudnorm`, `faststart`, duration tolerance `<= 0.5s`). JSON archive & standalone MP3 voice export also work. | Transcode deletes temp files (`fs.unlink`) in `finally`, which is good, **but any `> 0.5s` audio/video duration drift returns HTTP 422 and aborts download**. Legacy Remotion (`renderProjectVideo` in `cms/`) is disconnected. |

**Bottom line on "Without manually editing code":**  
A non-developer **can** load the demo story (`arctic-climate-summit`), edit text, switch to Wikimedia Commons images or graphic cards (`number`/`quote`), approve the editorial modal, and export a 9:16 or 16:9 MP4 via `DownloadModal` **without editing code**—provided Edge-TTS internet access is available and FFmpeg is installed. However, **importing fresh articles & AI scriptwriting fail without a separate local Ollama server**, **imported external images can remain permanently locked by the `licenseValidated` property mismatch bug unless replaced via Wikimedia**, **maps lose real map tiles on export**, and **whiteboard/chart/Piper/custom-mic workflows do not work**.

---

## E. Technical Stack (Verified Versions & Binaries)

### 1. Active Root Application (`/package.json`)
- **Runtime / Build:** Node.js `v22.23.5` (verified), npm `10.9.9` (verified), Vite `^8.3.5`, TypeScript `^7.0.2`, `@vitejs/plugin-react` `^6.1.2`
- **Frontend UI & State:** React `^19.3.1`, React DOM `^19.3.1`, Ant Design (`antd`) `^6.6.8`, `@ant-design/icons` `^6.3.4`, Tailwind CSS `^4.3.3` (`@tailwindcss/vite`), `@heroicons/react` `^2.2.0`, `zustand` `^5.0.16`, `ahooks` `^3.11.0`, `tailwind-merge` `^3.7.0`
- **Editing & Media Utils:** `@dnd-kit/core` `^6.3.1`, `@dnd-kit/sortable` `^10.0.0`, `@dnd-kit/utilities` `^3.2.2`, `react-image-crop` `^11.1.2`, `zod` `^4.6.7`
- **Node Middleware Dependencies (in `plugins/`):** `msedge-tts` `^2.1.1`, `@mozilla/readability` `^0.6.0`, `cheerio` `^1.2.0`, `jsdom` `^30.1.3`, `rss-parser` `^3.13.0`, `ipaddr.js` `^2.5.0`
- **Declared Scripts Missing Deps:** `"test": "vitest run"` (`vitest.config.ts` exists, **but `vitest` is not installed in `package.json`**, `./src/test/setup.ts` does not exist, and 0 JS/TS test files exist).

### 2. Legacy Subpackages (Not Installed in Current Container)
- **`cms/` (`@videofy/cms`):** Next.js `^16.1.6`, React `^19.2.4`, `@remotion/bundler` `^4.0.277`, `@remotion/player` `^4.0.433`, `@remotion/renderer` `^4.0.433`, `maplibre-gl` `^6.16.0`, `react-map-gl` `^8.1.0`, `sharp` `^0.35.5`, `@tanstack/react-query` `^5.90.21`, `axios` `^1.21.0`. (`cms/node_modules` missing.)
- **`player/` (`@videofy/player`):** `remotion` `^4.0.433`, `@remotion/animation-utils` `^4.0.433`, `@remotion/google-fonts` `^4.0.433`, `@remotion/player` `^4.0.433`, `tsup` `^8.5.1`. (`player/node_modules` missing.)
- **`api/` (`videofy-minimal` `0.2.0` in `pyproject.toml`):** Python `>=3.12,<3.13`, `fastapi>=0.135.1`, `uvicorn>=0.41.0`, `pydantic>=2.10.0`, `openai>=2.24.0` (`gpt-4o-mini` / `gpt-4o`), `elevenlabs>=2.38.0` (`eleven_turbo_v2_5`); optional `hotspot` group (`torch>=2.10.0`, `transformers>=5.3.0`, `timm`, `albumentations`, `pillow`, `numpy`).

### 3. System Binaries & External Services (Verified Live)
- **`ffmpeg` / `ffprobe`:** **INSTALLED** at `/usr/bin/ffmpeg` & `/usr/bin/ffprobe` (`ffmpeg version 4.4.2-0ubuntu0.22.04.1+esm17`).
- **`python3`:** **INSTALLED** at `/usr/bin/python3`, **but `pytest` and `uv` are NOT installed** (`No module named pytest`).
- **`piper` (Piper TTS):** **NOT INSTALLED** (absent from `$PATH`).
- **Ollama (`127.0.0.1:11434`):** **OFFLINE / UNREACHABLE** (`node scripts/check-environment.js` reported unreachable).
- **Remotion:** **NOT INSTALLED** at root; **25 FPS** in `player/src/types/constants.ts`, `VIDEO_WIDTH=1080`, `VIDEO_HEIGHT=1920`, rendered via `renderMedia({ codec: "h264", audioCodec: "aac", imageFormat: "jpeg" })` only in legacy `cms/src/lib/remotionRender.ts`.

---

## F. Problems and Limitations (Ranked by Severity)

### CRITICAL
1. **Total Absence of Whiteboard Animation & Motion-Chart Engines vs Audit Scope:** No SVG stroke tracing, hand drawing, progressive color reveal, image-to-whiteboard (`vtracer`/OpenCV), animated charts, timelines, or 2D characters exist anywhere in the codebase (`src/`, `player/`, `api/`).
2. **Hard Ollama Dependency Without Offline Fallback (`StartPage.tsx`, `ollamaClient.ts:573`, `AddFetchedArticle.tsx`, `DownloadModal.tsx`):** Any AI script generation, adding a second article, TikTok SEO metadata, or newsroom ranking fails whenever local Ollama (`127.0.0.1:11434`) is unavailable. Specifically, `rankNewsWithOllama` calls `assertOllamaRunning()` and rethrows before `fallbackRanking()` can run, throwing `newsError` on `StartPage`.
3. **Broken Segment Rights Toggle (`Segment.tsx:176` vs `DownloadModal.tsx:106`):** `Segment.tsx` saves certification to `segment.licenseValidated`, whereas `DownloadModal.tsx` blocks export whenever `media.licenseValidated !== true` on `mainMedia`/`images`. Additionally, `DownloadModal.tsx` uses a custom `getAllRenderedMedia()` instead of `src/lib/renderedMedia.ts` (`getUnvalidatedRenderedMedia`), blocking even graphic-mode segments if uncertified attached media remains in `segment.images`.
4. **Custom Microphone Recording Ignored in Preview & Export (`AudioRecorder.tsx` ↔ `VideofyPlayer.tsx` / `videoExportRecorder.ts`):** `AudioRecorder` saves `{ src: blobUrl, length: kb }` to `segment.customAudio`, which neither `VideofyPlayer` nor `videoExportRecorder` ever reads. Also `length` calculates file KB instead of audio seconds, and `blob:` URLs break after reload.

### HIGH
5. **Real-Time Browser Canvas Capture & Map Export Regression (`videoExportRecorder.ts`):** Exporting takes ≥1× full video duration via `<canvas>.captureStream(30)` + `MediaRecorder` (`document.hidden` disrupts `requestAnimationFrame`/timers). Cross-origin `<iframe>` maps (`MapComponent.tsx`) cannot be drawn onto Canvas, so exported MP4s replace maps with static radar circles (`videoExportRecorder.ts:787-817`).
6. **Piper TTS Claimed in Config/Diagnostics but Completely Unimplemented (`constants.ts:435`, `check-environment.js`, `viteTtsPlugin.ts`):** `buildDefaultConfig` declares `tts: "piper"` and `brands/french-news.json` configures `fr_FR-upmc-medium.onnx`, while the actual server plugin strictly calls cloud `msedge-tts`.
7. **Hardcoded Voice (`"fr-FR-DeniseNeural"`) & Ignored Motion Presets (`VideofyPlayer.tsx`, `DownloadModal.tsx`, `videoExportRecorder.ts`):** All TTS calls bypass `config.people.default.voice` and `/api/tts/voices`. `VideofyPlayer.tsx` and `videoExportRecorder.ts` also ignore `motionConfig.presets` (`Actu` / `Sobre` / `Mouvement réduit`).
8. **Silent `localStorage` Fallback Bug & Storage Limits (`storage.ts:126-127`):** `getGeneration(id)` returns `all[keys[0]]` when an unknown `generationId` is requested, risking silent cross-project confusion. Base64 uploaded images (`EditImage.tsx`) also risk hitting browser `localStorage` quota (~5 MB).
9. **Duration Preset & Section Budget Disconnect (`articleGenerator.ts` vs `sectionedScript.ts` vs `manuscriptProcessor.ts`):** `StartPage` calls `articleGenerator.ts` (fixed 4-section prompt ignoring `court`/`standard`/`long` word budgets) and `manuscriptProcessor.ts` overrides segment timings with `Math.max(3.0, words * 0.42)` instead of `sectionedScript.ts` or actual TTS audio durations (`fetchEdgeTts` is called later in player/export, potentially mismatching `segment.end - segment.start` and triggering `/api/transcode` HTTP 422 if drift `> 0.5s`).

### MEDIUM
10. **Non-Functional Brand Asset Upload (`EditConfig.tsx:107-111`):** `Upload` `beforeUpload` only displays a mock success toast and returns `false` without persisting assets.
11. **Dual Disconnected Codebases & Dead/Orphan Artifacts:** `/cms`, `/player`, `/api`, `/fetchers`, `/drizzle/schema.ts`, `/supabase/config.toml`, `/src/ai-gateway.types.ts`, `/src/lib/ollama.server.ts`, `/public/intro_outro_wipes/*.webm` (unused by active player), and `searchOpenverseMedia()` (`mediaService.ts`, unused by `ReplaceMedia.tsx`) create maintenance confusion.
12. **Zero Executable Automated Tests in Active App:** `npm test` (`vitest run`) fails because `vitest` is not installed, `src/test/setup.ts` is missing, and 0 `.test.ts`/`.test.tsx` files exist in `src/`. Python `tests/` (6 files for legacy `api/`) cannot run without `pytest` (`python3 -m pytest` fails).
13. **Vite Dev-Only Middleware Coupling (`vite.config.ts`):** All `/api/*` routes live inside Vite `configureServer` plugins; building for production (`npm run build` / `vite preview`) leaves all backend routes missing without a dedicated Node/Express server (`server.ts`).

### LOW
14. **Export Badge Suppression in Graphic Modes (`videoExportRecorder.ts:984`)** and **Unreliable Cross-Origin Fallback (`videoExportRecorder.ts:44-49`):** Falling back to non-CORS `Image()`/`Video()` loading can taint the Canvas and break `captureStream()`.
15. **Hardcoded Language & Watermark Strings (`"ACTU DIRECT"`, French UI)** and **External Music URL Dependency (`actions.google.com/.../rain_heavy.ogg`)**.

---

## G. Current Strengths

1. **Journalistic Verification & Compliance Architecture:** `EditorialWorkspace.tsx`, `editorialVerifier.ts`, `editorialCompliance.ts`, `scriptFingerprint.ts`, and `DownloadModal.tsx` enforce source read-only integrity, automated number/date/quote cross-checking, edit-triggered approval invalidation, RGPD blur coordinate validation (`renderedMedia.ts`), and JSON copyright audit-log export.
2. **Clean FFmpeg Two-Pass Normalization Pipeline:** `plugins/viteTranscodePlugin.ts` provides solid server-side MP4 transcoding (`libx264`, `yuv420p`, `loudnorm=I=-16:TP=-1.5:LRA=11`, `movflags +faststart`), `ffprobe` duration verification, request size caps (250 MB), and guaranteed temp-file cleanup.
3. **SSRF-Hardened News & Media Proxies:** `viteScrapingPlugin.ts` and `src/lib/newsroom.ts` implement HTTPS-only enforcement, DNS lookup validation against private/loopback IP ranges via `ipaddr.js`, redirect caps, byte limits, and publisher allowlisting.
4. **Word-Level Caption Timing & Web Audio Ducking:** `viteTtsPlugin.ts` extracts exact `wordBoundaries` from `msedge-tts` so both `VideofyPlayer.tsx` and `videoExportRecorder.ts` highlight spoken words in real time while ducking background music via `AudioParam` scheduling (`audioDucking.ts`).
5. **Well-Structured Legacy Remotion Composition:** `/player` and `/cms/src/lib/remotionRender.ts` already demonstrate a full Remotion 4 composition (`ArticlesSeries`) with MapLibre GL camera easing, `.webm` alpha-channel wipes, Ken Burns focal hotspots, and server-side `renderMedia`.

---

## H. Improvement Opportunities

1. **Reliability:** Fix the `Segment.tsx` ↔ `DownloadModal.tsx` `licenseValidated` mismatch; return `null` cleanly from `getGeneration()` for unknown IDs; wire `customAudio` (recording actual audio duration via `AudioContext.decodeAudioData` and persisting blobs in IndexedDB instead of volatile `blob:` URLs); unify `renderedMedia.ts` across preview and export; add a real `server.ts` Express entry point so `/api/*` plugins run in production too; install and fix Vitest (`src/**/*.test.ts`) and Python test environments.
2. **Production Workflow:** Wire `sectionedScript.ts` (which already honors `DURATION_PRESETS` and partial section retries) into `StartPage.tsx`; compute segment durations directly from generated Edge-TTS / `customAudio` durations before preview/export to eliminate `> 0.5s` drift errors; make `rankNewsWithOllama` gracefully fall back to `fallbackRanking()` when Ollama is offline; fix `EditConfig.tsx` asset upload via a persistent `/api/assets` route.
3. **Visual Quality:** Upgrade `videoExportRecorder.ts` from live-clock Canvas recording to deterministic frame-by-frame capture (or reconnect headless Remotion rendering); render real static/vector map tiles (e.g., OSM static tile stitching or MapLibre offscreen WebGL) in exported videos instead of concentric circles; activate the existing `/public/intro_outro_wipes/*.webm` overlays in the active renderer.
4. **Whiteboard Animation (Net-New Capability Required):** If whiteboard video production is the target product, build a dedicated whiteboard layer supporting: (a) SVG path extraction (`vtracer` or Potrace/OpenCV edge-to-SVG service), (b) progressive `stroke-dashoffset` / path-length interpolation with configurable stroke timing & direction, (c) animated SVG/PNG hand-with-pen follower tracking `(x, y)` tangent along the active path, and (d) post-stroke color/raster alpha reveal.
5. **Motion Graphics and Infographics:** Add declarative scene templates/renderers (Canvas + Remotion/SVG) for animated bar/line/pie charts, side-by-side comparison cards, interpolated numerical count-ups (`0 → target`), animated timelines, directional callout pins/arrows, and 2D character/icon packs. Wire `motionConfig.presets` (`Actu` / `Sobre` / `Mouvement réduit`) into both `VideofyPlayer.tsx` and `videoExportRecorder.ts`.
6. **AI Integrations:** Decouple from mandatory local Ollama (`127.0.0.1:11434`) by adding a clean server-side AI gateway/provider abstraction (e.g., Gemini API / OpenAI / Ollama optional) with deterministic non-AI fallback for newsroom ranking and extractive outlines; wire `config.people.default.voice` into Edge-TTS and actually implement local Piper TTS (ONNX/CLI) or Kokoro if offline TTS is required.
7. **User Interface:** Expose voice selection, Openverse search (`searchOpenverseMedia`), duration preset impact, and sound-effects controls directly in the editor; clarify when Ollama is offline with actionable non-blocking fallbacks rather than dead-end errors; unify English/French i18n if multi-language editorial teams are targeted.
8. **Performance:** Replace real-time 1× Canvas `MediaRecorder` recording with headless Chromium/Remotion or WebCodecs (`VideoEncoder`) / FFmpeg frame piping so exports run offline at deterministic frame timestamps regardless of tab visibility; deduplicate Edge-TTS requests between `DownloadModal.tsx` pre-check and `videoExportRecorder.ts` by sharing segment audio cache.

---

## I. Recommended Next Steps (Phased Roadmap — Audit Only, No Changes Applied)

### Phase 1 — Stabilize Existing Studio & Unblock End-to-End Flow
1. **Unblock Exports & Audio:** Align `Segment.tsx` / `DownloadModal.tsx` on `renderedMedia.ts` license validation; wire `segment.customAudio` into `VideofyPlayer.tsx` and `videoExportRecorder.ts` (storing audio in IndexedDB with real decoded duration); respect `config.people.default.voice` instead of hardcoding `fr-FR-DeniseNeural`.
2. **Offline AI Resilience & Storage Fixes:** Update `rankNewsWithOllama` to fall back cleanly to `fallbackRanking()` when Ollama is down; fix `getGeneration()` missing-ID fallback; wire `sectionedScript.ts` and TTS-driven segment durations to prevent FFmpeg `> 0.5s` drift failures.
3. **Testing Baseline:** Install `vitest` + `@testing-library/react` and add unit tests for `manuscriptProcessor`, `renderedMedia`, `editorialVerifier`, `storage`, and plugin endpoints; document or remove legacy `/cms`/`/player`/`/api` if superseded.

### Phase 2 — Fix Visual Export Parity & Production Server
1. **Map & Transition Parity:** Render real map imagery (static OSM tile grid or MapLibre canvas) inside `videoExportRecorder.ts` and support `.webm` intro/outro/wipe overlays from `/public/intro_outro_wipes`.
2. **Deterministic Export & Production Entry:** Migrate Vite middleware plugins into a standalone Express `server.ts` for production builds and replace real-time `rAF` Canvas recording with WebCodecs/FFmpeg or headless Remotion `renderMedia`.
3. **Local Voice Option:** Integrate actual Piper TTS (or Kokoro) behind `/api/tts` to match `constants.ts` and `check-environment.js`.

### Phase 3 — Build True Whiteboard & Infographic Capabilities
1. **Whiteboard Engine:** Add image-to-SVG vectorization (`vtracer` / OpenCV contour pipeline), progressive SVG path drawing (`getTotalLength` / `stroke-dashoffset`), hand-cursor path tracking, stroke-order/direction controls, and color reveal passes.
2. **Motion Infographics:** Implement animated charts (bar, line, comparison), interpolated number counters, timelines, callouts, and 2D character/SVG asset libraries reusable in both live preview and deterministic MP4 export.

---

## Appendix: Read-Only Verification Results

| Check Executed | Command | Result | Notes |
|---|---|---|---|
| **TypeScript Syntax Check** | `npm run lint` (`tsc --noEmit`) | **PASS** (exit 0) | Clean TypeScript compilation of `src`, `vite.config.ts`, `plugins`. |
| **Environment Diagnostic** | `node scripts/check-environment.js` | **PASS (Partial env)** | Node `v22.23.5` ✅; FFmpeg `4.4.2` ✅; Port `3000` active ⚠️; Piper TTS absent ℹ️; Ollama `:11434` offline ℹ️. |
| **JS/TS Unit Tests** | `npx vitest run` | **FAIL (Setup missing)** | `vitest` not installed in `package.json`; `./src/test/setup.ts` and `src/**/*.{test,spec}.{ts,tsx}` do not exist. |
| **Python Unit Tests** | `python3 -m pytest -q tests/` | **FAIL (Tool missing)** | `No module named pytest` (`pytest` & `uv` absent; 6 test files exist in `tests/` for legacy `api/` only). |
| **Legacy Subpackages Check** | `ls -d cms/node_modules player/node_modules` | **NOT INSTALLED** | Neither `/cms` nor `/player` dependencies are installed. |
