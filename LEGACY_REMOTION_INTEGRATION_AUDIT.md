# Legacy Remotion Integration Audit (`player/`, `cms/`, `@videofy/types` -> Active React + Vite Studio)

**Audit Scope & Mode:** Strictly **read-only** technical audit of the existing Remotion packages (`player/`, `cms/`, `types/`) and their integration points with the active React + Vite studio (`src/`, `plugins/`, `public/`). No files were modified, no dependencies were installed, and no builds or renders were executed.

---

## Executive Snapshot

The repository contains a genuine, structurally clean Remotion 4.0.433 video composition library (`@videofy/player`) and a server-side Next.js render wrapper (`cms/src/lib/remotionRender.ts`) paired with shared Zod contracts (`@videofy/types`). However, the active Vite studio (`src/`) currently bypasses `@videofy/player` completely in favor of a bespoke DOM/CSS preview player (`src/components/Player/VideofyPlayer.tsx`) and a real-time HTML5 Canvas `MediaRecorder` exporter (`src/services/videoExportRecorder.ts`).

**Core Verdict:** `@videofy/player` provides a solid architectural foundation (`RemotionRoot`, `Player`, `ArticlesSeries`, `ImageAnimation`, `ArticleProgress`, `PhotoCredits`, `Intro`/`Outro`/`Wipe`, and `remotionRender.ts`) that should be **preserved and incrementally extended—not rebuilt from scratch**. Before connecting it to the active Vite app, specific bugs (in `cssStringToReactStyle`, `MapComponent`, `VideoAsset`, audio timing/concatenation, and `@videofy/types` schema drift) and missing dependencies (`cms/node_modules`, `player/node_modules`, Chromium headless runtime, and root package linking) must be addressed.

---

## Per-File & Component Finding Matrix

Every key module across `player/`, `cms/`, `types/`, and the active Vite boundary is classified below with exact code evidence and an explicit action (`KEEP`, `REPAIR`, `EXTEND`, or `REPLACE`).

| File Path | Component / Function | Status | Evidence Supporting Conclusion | Recommended Action |
| :--- | :--- | :--- | :--- | :--- |
| `/player/src/RemotionRoot.tsx` | `RemotionRoot` (`"ArticlesSeries"` `<Composition>`) | **Working / Static Defaults** | Lines 16–44 register `"ArticlesSeries"` at 25 FPS (`VIDEO_FPS = 25`), `1080×1920`, with `calculateMetadata` computing dynamic `durationInFrames` via `getFullDuration` and spreading `width`/`height` from `inputProps`. Note `initialTotalDuration = 0` (line 16) throws if Remotion validates static metadata before `calculateMetadata` runs (`durationInFrames` must be `>= 1`). | **EXTEND** |
| `/player/src/Player.tsx` | `Player` (`forwardRef<PlayerRef>`) | **Complete / Missing Props** | Lines 26–64 wrap `@remotion/player`'s `RemotionPlayer` cleanly with `acknowledgeRemotionLicense`, `controls`, `durationInFrames={totalDuration}`, `fps={VIDEO_FPS}`. **Gap:** `Props` (lines 17–24) omits `backgroundMusic` and `disabledLogo`, even though `ArticlesSeries` supports both (lines 44–45). Line 43 renders empty `<div />` if `totalDuration === 0`. | **EXTEND** |
| `/player/src/ArticlesSeries.tsx` | `ArticlesSeries`, `buildExpandedPlayerConfig`, `buildSeriesSequences`, `collectPrefetchUrls` | **Complete / Asset & Sync Assumptions** | Lines 147–245 compose `Intro` → `ReporterVideo` → `ExternalDisplayArticle` + `Wipe` → `ReporterVideo` → `Outro` inside `<Series>`. Prefetches image/video URLs (`prefetch`, lines 264–270) and loads fonts via `FontFace` + `delayRender` (lines 283–301). **Risks:** Throws if `assetBaseUrl` is falsy (line 95); assumes `/api/brand-assets/...` routes from `brands/default.json`; skips maps during prefetch (line 130); plays global `<BackgroundMusic>` without speech ducking. | **EXTEND** |
| `/player/src/Sequence/ExternalDisplayArticle.tsx` | `ExternalDisplayArticle`, `getSegmentDurationSeconds`, `getMoodMusicUrl`, `buildTextSequences` | **Partially Broken / Tightly Coupled** | Dispatches `map`, `video`, `image` and overlays `<Text>`, `<PhotoCredits>`, `<ArticleProgress>`, mood `<Audio>`, and voice `<Audio>`. **Bugs:** (1) Line 174 passes `volume={hasText ? 0 : 100}` to Remotion `<Video>` (Remotion expects `0..1`, not `0..100`); (2) Line 185 passes `roundToNearestFrame(segment.end - segment.start)` to `ImageAnimation` instead of `segmentDurationSeconds`, desyncing Ken Burns when `customAudio.length` overrides segment length; (3) Lines 203–211 slice a single concatenated `manuscript.meta.audio.src` by `segment.start`/`segment.end`—incompatible with active Edge-TTS per-segment audio (`audioBase64`) unless adapted; (4) `MoodMusic` overlaps global `BackgroundMusic` with zero ducking. | **REPAIR** & **EXTEND** |
| `/player/src/Components/ImageAnimation.tsx` | `ImageAnimation` | **Complete / Solid** | Uses `useCurrentFrame()`, `interpolate(..., Easing.inOut(Easing.ease))`, `@remotion/animation-utils` (`makeTransform`, `rotate`, `scale`, `translate`), `objectPosition: hotspot`, `transformOrigin: hotspot`, and `<Img>`. Lacks GDPR `blurRegions` overlay support present in active `VideofyPlayer.tsx`. | **EXTEND** |
| `/player/src/utils/calculateCameraMovement.ts` | `calculateCameraMovement` | **Complete & Pure** | Supports 11 deterministic modes (`none`, `pan-left/right/up/down`, `zoom-in/out`, `zoom-rotate-left/right`, `zoom-out-rotate-left/right`) over `effect ∈ [0, 2]`. | **KEEP** |
| `/player/src/utils/getHotspot.ts` | `getHotspot` | **Complete / Minor Gap** | Computes `(hotspot.x + hotspot.width / 2) / imageAsset.size.width` (lines 7–14), falling back to `"50% 50%"`. Does not fall back to `hotspot.x_norm` / `hotspot.y_norm` when `imageAsset.size` is missing or `0`. | **EXTEND** |
| `/player/src/Components/VideoAsset.tsx` | `VideoAsset` | **Buggy / Unsafe Props** | Imports unused `OffthreadVideo` (line 4); renders `<Video>` with `startFrom={asset?.startFrom && roundToNearestFrame(asset.startFrom)}` (line 16) and `endAt={asset?.endAt && roundToNearestFrame(asset.endAt)}` (line 17). If `endAt` is `0` or `undefined` or `<= startFrom`, or when exporting headless (where `OffthreadVideo` is preferred for frame determinism over `<Video>`), playback/render stability suffers. Does not render `blurRegions`. | **REPAIR** & **EXTEND** |
| `/player/src/Components/Map/MapComponent.tsx` | `MapComponent` | **Fragile / Render-Blocking Risks** | Uses `maplibre-gl` with hardcoded `https://demotiles.maplibre.org/style.json` (line 18). **Bugs:** (1) Lines 36, 62, 74, 100 call `delayRender` on mount AND on every `frame` change (`useEffect` depends on `frame`), calling `easeTo` + `mapInstance.once("idle", ...)`. If tiles fail/offline, WebGL is absent in headless Chromium, or `idle` doesn't re-fire when camera barely moves during `stillFrames`, `delayRender` times out and crashes the render! (2) Line 86 `[durationInFrames - stillFrames, durationInFrames]` lacks `extrapolateLeft: "clamp"` and breaks if `stillFrames >= durationInFrames` or `bearing` clamp starts negative. (3) Line 41 checks `config.styles?.all?.map?.marker` (`object`), whereas `brands/default.json:58` uses `config.colors.map.marker` (`string`). | **REPAIR** |
| `/player/src/Components/Text.tsx` | `Text`, `NewlineParser` | **Working / Basic** | Renders multi-line styled caption banners supporting `top`/`middle`/`bottom` placement and portrait/landscape overrides. Does **not** support word-by-word highlight (`wordBoundaries` from Edge-TTS) or pronunciation cleanup (`parsePronunciationText`). | **EXTEND** |
| `/player/src/Components/ArticleProgress.tsx` | `ArticleProgress` | **Complete** | Renders numbered multi-article story badges (`length > 1`, lines 19–21). Does not render the per-segment top progress bar used in active `VideofyPlayer.tsx`. | **KEEP** / **EXTEND** |
| `/player/src/Components/PhotoCredits.tsx` | `PhotoCredits`, `VideoGlyph` | **Complete** | Vertical rotated attribution overlay (`writingMode: "vertical-rl"`, inline SVG icon, lines 19–80). Only reads `byline`; active studio also tracks `author`, `license`, `source`. | **EXTEND** |
| `/player/src/Sequence/Assets/Intro.tsx`, `Outro.tsx`, `Wipe.tsx` | `Intro`, `Outro`, `Wipe` | **Complete (Codec-Dependent)** | Wrap `<OffthreadVideo transparent src={isPortrait ? asset.portrait : asset.landscape} />` inside `<Sequence>`. Note `/player/src/public/` contains `introvignett.webm`, `sluttvignett.webm`, `wipe.webm`, while `/public/intro_outro_wipes/` contains `intro.webm`, `intro-16-9.webm`, `outro.webm`, `outro-16-9.webm`, `wipes/wipe-portrait.webm`, `wipes/wipe-landscape.webm`. Requires VP8/VP9 alpha-channel decode support in Chromium/FFmpeg during headless rendering. | **KEEP** / **REPAIR URL config** |
| `/player/src/Sequence/Assets/Logo.tsx` | `Logo` | **Complete / Dependent on CSS Parser** | Renders `<img src={logo} />` inside `<Sequence>` using `cssStringToReactStyle(logoStyle)` (line 11). Works once `cssStringToReactStyle` is repaired. | **KEEP** |
| `/player/src/Sequence/Assets/BackgroundMusic.tsx` | `BackgroundMusic` | **Incomplete (No Ducking)** | Renders `<Audio src={backgroundMusic} volume={volume} loop />` (line 18) with constant `volume`—lacks frame-based voice-over ducking (`volume={(f) => ...}`), unlike active `VideofyPlayer.tsx` & `videoExportRecorder.ts`. | **EXTEND** |
| `/player/src/Sequence/Assets/ReporterVideo.tsx` | `ReporterVideo` | **Complete / Unused** | Wraps portrait/landscape `<Video>` for reporter intro/outro (never populated in `brands/*.json`). | **KEEP** |
| `/player/src/utils/cssStringToReactStyle.ts` | `cssStringToReactStyle` | **Broken** | **Bugs:** (1) Line 18 `rule.split(":")` corrupts URLs containing colons (`url(https://...)`); (2) Line 31 calls `isNaN(value as unknown as number)` on strings (`"100px"` -> `NaN` -> returns `"100px"`, **but `"0"` or `"400"` (`font-weight`) -> `isNaN("400") === false` -> returns number `400`**); (3) Lines 33–35 contain a dead ternary `value.endsWith("px") ? numericValue : numericValue`, returning `numericValue` even for `"15%"` (`15` instead of `"15%"` -> treated as `15px`!). | **REPAIR** |
| `/player/src/utils/timestamps.ts` | `roundToNearestFrame`, `getSegmentDuration`, `getFullDuration` | **Partially Broken / Edge-Case Bugs** | Computes total duration at 25 FPS accounting for intro/outro/wipe offsets and custom audio lengths. **Bugs:** (1) If `customAudio.length` overrides a segment's duration, `textLine.start - segment.start` in `ExternalDisplayArticle` and global audio offsets remain unshifted; (2) Returns `0` when manuscripts are empty (breaks `<Composition durationInFrames={0}>`); (3) `VIDEO_FPS = 25` is hardcoded instead of configurable (active canvas export uses 30 FPS). | **REPAIR** |
| `/player/src/utils/getAssetUrl.ts` | `getAssetUrl` | **Complete (Needs `blob:`/`/` support)** | Passes `http(s):` and `data:` through; prepends `baseUrl/` otherwise. Does **not** handle `blob:` URLs (which `src/` uses for local uploads/recordings) — line 9 would prepend `baseUrl/blob:http://...`! | **REPAIR** |
| `/player/src/studio-index.ts`, `index.ts`, `remotion.config.ts` | `registerRoot`, exports, `Config` | **Complete** | `studio-index.ts` calls `registerRoot(RemotionRoot)`; `index.ts` exports `Player`, `ArticlesSeries`, `RemotionRoot`, `getFullDuration`, `VIDEO_*`; `remotion.config.ts` sets `jpeg` image format and Tailwind webpack override. Note `cms/src/lib/remotionRender.ts` points directly to `player/src/studio-index.ts`. | **KEEP** |
| `/cms/src/lib/remotionRender.ts` | `getServeUrl`, `prewarmRemotionBundle`, `renderProjectVideo` | **Complete (Isolated in Next.js `cms/`)** | Uses `@remotion/bundler` (`bundle`) + `@remotion/renderer` (`selectComposition`, `renderMedia` H.264/AAC) targeting `../player/src/studio-index.ts`. **Limits:** Caches `bundlePromise` indefinitely without invalidation during dev; hardcodes `projects/${projectId}/output/render-${orientation}.mp4`; lacks progress callback (`onProgress`) streaming to UI; uses Next.js `process.cwd()` path assumptions; missing Chromium `--gl=angle` / `--no-sandbox` args if run inside containers. | **EXTEND** (Port pattern to Vite/Express server) |
| `/cms/src/app/api/render/local/route.ts` | `POST /api/render/local` | **Disconnected from Active Vite App** | Validates body against `@videofy/types`, calls `renderProjectVideo`, returns `http://127.0.0.1:8001/projects/...` (assumes legacy Python FastAPI `:8001` is running). Unused by active Vite app (`src/`). | **REPLACE** (with Vite/Express `/api/render/remotion` endpoint) |
| `/types/src/*.ts` & `/types/package.json` | `@videofy/types` Zod schemas | **Drifted & Misconfigured** | `types/package.json` bizarrely lists `@remotion/bundler`, `axios`, `maplibre-gl`, `sharp` as runtime deps (lines 20–25) instead of `zod`. Schemas enforce strict `.url()` (rejects `data:` & relative `/api/...` paths), require numeric `segment.id: number` (active `src/types/index.ts` allows `number \| string`), require `.datetime()` on `pubdate`, and lack `graphicMode`, `blurRegions`, `wordBoundaries`, `licenseValidated`, `source`, `author`, and `sceneTemplate` fields. | **EXTEND** / **REPAIR** |
| `/src/components/Player/VideofyPlayer.tsx` & `/src/services/videoExportRecorder.ts` | Active Vite Preview & Canvas Exporter | **Active Production Path (No Remotion)** | `VideofyPlayer.tsx` (771 lines) plays active manuscripts with Edge-TTS `fetchEdgeTts`, word-level highlighting, `AudioContext` ducking, `graphicMode` (`number`/`quote`/`map`), and `blurRegions`. `videoExportRecorder.ts` (1061 lines) duplicates all drawing onto HTML5 Canvas + `MediaRecorder` at 30 FPS (real-time duration, stalls if browser tab hidden). | **KEEP as Fallback** during incremental migration; gradually unify visual rendering inside `@videofy/player` |

---

## Detailed Answers to the 10 Audit Questions

### 1. Which Remotion components are complete and reusable?
The core composition hierarchy in `/player/src/` is modular, React 19 + Remotion 4.0.433 compatible, and directly reusable once linked into the workspace:
- **`RemotionRoot` (`/player/src/RemotionRoot.tsx`)**: Properly wraps `<Composition id="ArticlesSeries">` with dynamic `calculateMetadata` computing total duration and aspect ratio from `inputProps`.
- **`Player` (`/player/src/Player.tsx`)**: Clean `forwardRef<PlayerRef>` wrapper around `@remotion/player` exposing play/pause/seek ref controls to host UIs.
- **`ArticlesSeries` (`/player/src/ArticlesSeries.tsx`)**: Complete multi-article timeline orchestrator handling `intro`, `reporterIntro`, article `ExternalDisplayArticle` sequences, `wipe` transitions with negative frame overlaps, `reporterOutro`, `outro`, global `Logo`, `BackgroundMusic`, asset prefetching (`prefetch`), and dynamic `FontFace` loading (`delayRender`/`continueRender`).
- **`ImageAnimation` (`/player/src/Components/ImageAnimation.tsx`)** + **`calculateCameraMovement.ts`**: Deterministic, frame-accurate Ken Burns effects (`scale`, `translate`, `rotate`) with easing (`Easing.inOut(Easing.ease)`) and focal-point anchoring (`objectPosition` / `transformOrigin`).
- **`ArticleProgress.tsx` & `PhotoCredits.tsx`**: Self-contained, config-themed overlay components ready for extension.
- **`Intro.tsx`, `Outro.tsx`, `Wipe.tsx`, `ReporterVideo.tsx`**: Clean `<Sequence>` + `<OffthreadVideo transparent>` / `<Video>` wrappers matching the existing `/public/intro_outro_wipes/*.webm` and `/player/src/public/*.webm` assets.
- **`remotionRender.ts` (`/cms/src/lib/remotionRender.ts`)**: Proven server-side `@remotion/bundler` + `@remotion/renderer` pipeline outputting H.264/AAC MP4s.

---

### 2. Which components are incomplete, broken or disconnected?

1. **`cssStringToReactStyle.ts` (`/player/src/utils/cssStringToReactStyle.ts`, lines 18–38) — BROKEN**:
   - `rule.split(":")` breaks any CSS value containing `:` (e.g. `url(https://...)`).
   - `isNaN(value)` treats numeric strings like `"400"` (`font-weight: 400`) cleanly by coincidence, **but** lines 33–35 execute `value.endsWith("px") ? numericValue : numericValue`—an identical-branch bug that converts `"15%"` or `"1.5em"` into the bare number `15` or `1.5`, which React then renders as `15px` / `1.5px`!
2. **`ExternalDisplayArticle.tsx` (`/player/src/Sequence/ExternalDisplayArticle.tsx`) — BROKEN PROPS & AUDIO SYNC ASSUMPTIONS**:
   - Line 174 sets `volume={hasText ? 0 : 100}` on `<VideoAsset>`; Remotion `<Video volume>` takes `0..1` (not `0..100`).
   - Line 185 passes `durationInFrames={roundToNearestFrame(segment.end - segment.start)}` to `<ImageAnimation>`, ignoring `segmentDurationSeconds` when `customAudio.length` or video length overrides duration (causing Ken Burns to end early or stretch incorrectly).
   - Lines 203–211 assume **one monolithic article narration file** (`manuscript.meta.audio.src`) sliced by `[segment.start, segment.end]`. Meanwhile, the active Vite studio (`src/lib/manuscriptProcessor.ts:65`) leaves `/assets/voice-sample.wav` as a placeholder and generates **per-segment** Edge-TTS audio (`audioBase64` + `words`) at runtime.
3. **`VideoAsset.tsx` (`/player/src/Components/VideoAsset.tsx`) — UNSAFE & RENDERER-INCOMPATIBLE**:
   - Unused `OffthreadVideo` import (line 4); uses `<Video>` instead, which is less deterministic than `<OffthreadVideo>` during headless `renderMedia` seeking/looping.
   - `startFrom={asset?.startFrom && roundToNearestFrame(asset.startFrom)}` and `endAt={asset?.endAt && roundToNearestFrame(asset.endAt)}` (lines 16–17) will pass `undefined` or `0` edge cases dangerously if `endAt <= startFrom`.
4. **`MapComponent.tsx` (`/player/src/Components/Map/MapComponent.tsx`) — RENDER-HANG RISK**:
   - Calls `delayRender("Moving camera...")` on **every frame** (`useEffect` dependency `[..., frame]`, lines 69–112) and waits on `mapInstance.once("idle", ...)`. If WebGL fails in headless Chromium, external tiles (`demotiles.maplibre.org`) time out, or `stillFrames > durationInFrames` causes static `easeTo` without firing `idle`, Remotion's 30s `delayRender` timeout aborts the entire video render.
   - `interpolate(frame, [durationInFrames - stillFrames, durationInFrames], [0, rotation])` (lines 84–91) lacks `extrapolateLeft: "clamp"` and crashes if `stillFrames === 0` (`inputRange` strictly increasing violation when `[N, N]`) or `stillFrames > durationInFrames`.
   - `markerStyleConfig` (lines 41–45) reads `config.styles.*.map.marker`, ignoring `config.colors.map.marker` used in `brands/default.json:59`.
5. **`getAssetUrl.ts` (`/player/src/utils/getAssetUrl.ts`, line 9) — INCOMPLETE PROTOCOL SUPPORT**:
   - Only whitelists `https?:` and `data:`; `blob:` URLs (created by local file uploads / audio recorder in the active studio) get corrupted into `${baseUrl}/blob:http://...`.
6. **`Player.tsx` (`/player/src/Player.tsx`, lines 17–24) — MISSING PROPS**:
   - `Props` omits `backgroundMusic?: boolean` and `disabledLogo?: boolean` that `ArticlesSeries` already accepts (`ArticlesSeries.tsx:44-45`).
7. **`cms/` & `brands/default.json` — DISCONNECTED FROM ACTIVE VITE ROUTES**:
   - `brands/default.json` and `brands/french-news.json` reference `/api/brand-assets/brand_assets/...` and `/api/brand-assets/intro_outro_wipes/...`. That route only exists in Next.js (`cms/src/app/api/brand-assets/[...assetPath]/route.ts`), **not** in Vite (`plugins/`), even though Vite already serves `/brand_assets/...` and `/intro_outro_wipes/...` from `/public/`.
   - `cms/src/app/api/render/local/route.ts` and `cms/src/components/EditPage/Preview/DownloadModal.tsx` are completely disconnected from `src/`.
8. **`@videofy/types` (`/types/`) — DRIFTED FROM `src/types/index.ts`**:
   - Active `src/types/index.ts` evolved independently (added `graphicMode`, `blurRegions`, `licenseValidated`, `source`, `author`, `displayText`, string segment IDs, relaxed `.url()` checks). `@videofy/types` rejects active studio manuscripts on Zod parse.

---

### 3. Do the existing transitions, Ken Burns effects, maps and audio features actually work?

| Feature | Works in Browser `<Player>`? | Works in Headless `renderMedia`? | Technical Reality & Caveats |
| :--- | :--- | :--- | :--- |
| **Transitions (`Intro`, `Outro`, `Wipe`)** | **Mostly Yes** (once paths resolve) | **Conditional** | Negative `<Series.Sequence offset={...}>` math (`intro.offset: -0.88`, `wipe.offset: -0.76`) overlaps sequences cleanly, and `<OffthreadVideo transparent>` supports alpha WebM. **Caveat:** Requires valid asset URLs (`/intro_outro_wipes/...` instead of `/api/brand-assets/...` in Vite) and Chromium/FFmpeg VP8/VP9 alpha support. Currently **not connected at all** in active `VideofyPlayer.tsx` or `videoExportRecorder.ts`! |
| **Ken Burns (`ImageAnimation`)** | **Yes** | **Yes** | Deterministic frame-based `interpolate` + `makeTransform` works reliably in both preview and `renderMedia` for all 11 camera presets, centered on `getHotspot`. Needs `segmentDurationSeconds` fix on line 185 of `ExternalDisplayArticle.tsx` and `x_norm`/`y_norm` fallback. |
| **Maps (`MapComponent` with `maplibre-gl`)** | **Yes (with internet & WebGL)** | **Fragile / High Failure Risk** | In browser preview, `maplibre-gl` renders vector tiles (`demotiles.maplibre.org`). In headless `renderMedia`, per-frame `delayRender` + `easeTo` + `"idle"` often stalls or crashes if `--gl=angle`/SwiftShader isn't configured, if `stillFrames === 0`, or if tile requests rate-limit/timeout. Also `maplibre-gl` is **missing** from `player/package.json`! |
| **Voice Audio (`ExternalDisplayArticle`)** | **Only with legacy `meta.audio.src` or `customAudio`** | **Only with legacy `meta.audio.src` or `customAudio`** | Active studio generates per-segment Edge-TTS `data:audio/mp3;base64,...` via `/api/tts` without merging into `meta.audio.src`. Without an adapter injecting `customAudio: { src: audioBase64, length: durationSec }` (or a dedicated per-segment `voiceAudio` field), `player/` falls back to `/assets/voice-sample.wav`. |
| **Background & Mood Music** | **Partial (No Ducking)** | **Partial (No Ducking)** | Global `<BackgroundMusic>` and per-segment `moodMusic` play at flat volume (`1` or `0.5`)—there is **no voice ducking** (unlike `VideofyPlayer.tsx` and `videoExportRecorder.ts` which duck music to `motionConfig.ducking.duckLevel` during speech), and if both are configured they overlap simultaneously. |

---

### 4. Does the project have a reusable scene-template architecture?

**No — not yet.**

- `@videofy/player` currently implements **only a single monolithic scene renderer** (`ExternalDisplayArticle.tsx` lines 169–193), which switches on `primaryAsset?.type` across 3 hardcoded asset types (`"map"`, `"video"`, `"image"`) with an overlaid `<Text>` banner and `<PhotoCredits>`.
- There is **no scene-type abstraction**, **no template registry**, **no discriminated union schema** for visual scenes, and **no layout composition slots** (split-screen, picture-in-picture, lower-third, stat card, whiteboard canvas, chart card).
- The active studio (`VideofyPlayer.tsx:418-551` & `videoExportRecorder.ts:465-826`) partially introduced `graphicMode: "none" | "auto" | "number" | "quote" | "map"`, but hardcoded it inline inside two separate 770+ line UI/Canvas files rather than reusable scene components.

---

### 5. How can we extend it to support rich whiteboard, infographics, timelines, 2D characters & reusable scene templates?

Because Remotion renders deterministic React trees indexed by `useCurrentFrame()` and `fps` (inside `useVideoConfig()`), all five capabilities can be cleanly layered onto `@videofy/player` as **declarative scene components** inside a unified Scene Registry—giving **100% parity between interactive preview and MP4 export**:

1. **Reusable Scene-Template Architecture (`SceneDispatcher` + Registry)**
   - Introduce an optional `scene` / `template` discriminated union on `segmentSchema` (keeping existing `mainMedia`/`images` 100% backward-compatible as the default `"media"` scene):
     - `template: "media"` (existing `ImageAnimation` / `VideoAsset` / `MapComponent`)
     - `template: "whiteboard"` (SVG path sketch + hand + color reveal)
     - `template: "chart"` (bar, line, pie/donut, comparison cards)
     - `template: "timeline"` (chronological milestone track + focus zoom)
     - `template: "stat-callout"` (animated counters, numbers, quotes — migrating & upgrading `VideofyPlayer`'s `number`/`quote` cards into Remotion)
     - `template: "character-explainer"` (2D character rig / Lottie + speech bubble / lower-third)
   - Implement a `<SceneRenderer segment={segment} config={config} ... />` dispatcher inside `ExternalDisplayArticle.tsx` with a shared `<SceneFrame>` wrapper handling common overlays (`blurRegions`, `PhotoCredits`, `Text`/karaoke captions, `ArticleProgress`).

2. **SVG Whiteboard Drawing Animations**
   - Install **`@remotion/paths`** (`evolvePath`, `getLengthAtPoint`, `getPointAtLength`, `getTangentAtLength`, `normalizePath`).
   - Build `<WhiteboardScene>`:
     - Renders a paper/board background (`#FAF8F5` with subtle grid/grain SVG filter) and ordered `strokes: Array<{ d, stroke, strokeWidth, fill?, order, startAt?, duration? }>`.
     - For each path, drives `const progress = interpolate(frame, [startFrame, endFrame], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })` and applies `evolvePath(progress, d)` (`strokeDasharray` + `strokeDashoffset`).
     - Computes exact pen tip coordinates `(x, y)` and angle using `getPointAtLength(d, length * progress)` / `getTangentAtLength` to translate/rotate an SVG hand-with-marker overlay along the active stroke!
     - **Color / Raster Reveal:** After stroke completion (`progress >= 1`), fades/clips the colored SVG fills or underlying raster image (`opacity` / SVG `<mask>`) cleanly.
     - **Optional Photo-to-Whiteboard:** Extend `plugins/viteMediaPlugin.ts` (or a small Node SVG vectorizer / Potrace / optional Python OpenCV+vtracer microservice if enabled) to convert uploaded PNG/JPEGs into multi-path stroke JSON on demand.

3. **Animated Infographics & Charts**
   - Build pure-SVG Remotion-driven `<ChartScene>` components (`BarChartScene`, `LineChartScene`, `ComparisonSplitScene`, `DonutChartScene`) animated strictly with `spring({ frame, fps, config: { damping: 14 } })` and `interpolate()`—**never CSS transitions or JS `requestAnimationFrame`**, which break deterministic frame stepping in `renderMedia`.
   - Use `@remotion/paths` `evolvePath` for smooth line-graph curve drawing and data-point pop-in springs, with clean axis labels, unit formatting, and source citations aligned to `playerConfig.colors`.

4. **Timelines & Animated Statistics**
   - **`<TimelineScene>`**: Horizontal or vertical SVG/Flex track drawing the connector line via `evolvePath`, activating dated nodes sequentially synchronized to segment progress or `wordBoundaries` timestamps, with smooth camera/container focus shift toward the active milestone.
   - **`<AnimatedStatScene>`**: Replaces static `numberMatch` cards with animated numerical counters (`interpolate` from `0` to `targetValue` with locale formatting + unit suffix + `spring()` scale punch + optional sparkline/arrow badge).

5. **2D Characters & Motion Graphics**
   - Install **`@remotion/lottie`** (for After Effects / Rive / Lottie JSON rigged presenters & expressive icons synchronized via `playbackRate` or frame mapping) **OR** build modular layered `<Character2D>` SVG puppets (body, head tilt, blinking eyes via modulo frame cadence, and 3-state mouth viseme cycle driven by TTS word timings / active speech intervals from `words[]`!).
   - Combine with reusable motion-graphics overlays (`LowerThird`, `BadgePop`, `CalloutArrow` via `@remotion/paths` + `spring`).

---

### 6. What dependencies and runtime requirements are missing?

Inspection of `/package.json`, `/player/package.json`, `/cms/package.json`, `/types/package.json`, and the filesystem confirms:

1. **Workspace packages are NOT installed or linked:**
   - `cms/node_modules` and `player/node_modules` do **not** exist on disk.
   - Root `/package.json` has **no** `"workspaces"` field and **does not depend on** `@videofy/player`, `@videofy/types`, `remotion`, `@remotion/player`, `@remotion/bundler`, `@remotion/renderer`, `@remotion/animation-utils`, `@remotion/google-fonts`, `@remotion/paths`, or `maplibre-gl`.
2. **Version mismatches across packages:**
   - Root uses `react@^19.3.1`, `zod@^4.6.7`, `typescript@^7.0.2`, `vite@^8.3.5`.
   - `player/` uses `react@^19.2.4`, `typescript@^5.9.3`, `@remotion/*@^4.0.433`.
   - `cms/` mixes `@remotion/bundler@^4.0.277` with `@remotion/player@^4.0.433` & `@remotion/renderer@^4.0.433` (Remotion explicitly requires **exact matching patch versions** across all `remotion` and `@remotion/*` packages to avoid bundler/runtime mismatches!).
   - `types/package.json` declares `zod` as `peerDependencies` (`4.3.6`), while wrongly putting `@remotion/bundler`, `axios`, `maplibre-gl`, `sharp` in `dependencies`.
3. **Missing animation & rendering packages for enhancements:**
   - `@remotion/paths` (essential for SVG whiteboard `evolvePath`, pen coordinates, line charts, timelines).
   - `@remotion/transitions` (optional smooth crossfades/slides alongside `.webm` wipes).
   - `@remotion/lottie` + `lottie-web` (optional for rigged 2D Lottie characters/icons).
   - `maplibre-gl` in root / `player` (if Remotion `MapComponent` renders inside Vite without importing `src`'s map component).
4. **System / Server Runtime Requirements for `@remotion/renderer`:**
   - **FFmpeg & FFprobe:** Already present on this host (`/usr/bin/ffmpeg` 4.4.2, `/usr/bin/ffprobe`). Note `@remotion/renderer` also bundles/downloads its own `ffmpeg`/`ffprobe` binary or can use system binaries.
   - **Chromium / Chrome Headless Shell:** Required by `@remotion/renderer` (`ensureBrowser()`). In Linux container / gVisor sandboxes, Chromium typically requires `chromiumOptions: { enableMultiProcessOnLinux: false, gl: "angle" }` (or `"swiftshader"`) and `--no-sandbox` / required shared libs (`libnss3`, `libgbm1`, `libasound2`, etc.). **Must be verified before relying on server-side `renderMedia`.**
   - **Express / HTTP Server (`server.ts`):** Currently `vite.config.ts` mounts custom dev plugins (`viteScrapingPlugin`, `viteTtsPlugin`, `viteMediaPlugin`, `viteTranscodePlugin`). For production + reliable long-running Remotion renders (`600s` timeout), server-side `renderMedia` belongs in a Node Express `server.ts` route (per project architecture guidelines) or dedicated Vite middleware in dev + Express in prod.

---

### 7. How can Remotion connect to the active Vite application?

Currently, `src/components/EditPage/Preview/PreviewOutput.tsx` renders `<VideofyPlayer>` and `src/components/EditPage/Preview/DownloadModal.tsx` calls `recordPlayerVideo()` (`videoExportRecorder.ts`). Remotion can connect cleanly via **two bridges (Preview + Export)** without touching the editorial workflow (`StartPage`, `EditPage`, `SegmentList`, `ttsService`, `manuscriptProcessor`):

1. **Adapter Layer (`src/lib/remotionAdapter.ts`):**
   - Transforms active Vite `ProcessedManuscript[]` + `PlayerConfig` into clean `@videofy/player`-compatible props:
     - Rewrites `/api/brand-assets/...` URLs → root public paths (`/brand_assets/...`, `/intro_outro_wipes/...`) when running under Vite.
     - Attaches pre-fetched Edge-TTS `audioBase64` and measured audio duration onto each segment (`customAudio: { src: ttsData.audioBase64, length: ttsData.durationSec }`, plus optional `wordBoundaries: ttsData.words`)—so `@videofy/player` renders real French Edge-TTS narration instead of `/assets/voice-sample.wav`.
     - Maps `mainMedia` ↔ `images[0]`, preserves `blurRegions`, `graphicMode`, `author`/`license`/`source`, and fills missing `imageAsset.size` defaults safely.
2. **Interactive Preview Bridge (`src/components/Player/RemotionPreviewPlayer.tsx`):**
   - Wraps `@videofy/player`'s `<Player>` using Vite's resolved `manuscripts` + `playerConfig` + Edge-TTS map.
   - Can initially run behind a toggle (`"Aperçu Remotion"` vs `"Aperçu Classique"`) inside `PreviewOutput.tsx`, allowing side-by-side verification with zero disruption to users.
3. **Server-Side Render Bridge (`server.ts` / `/api/render/remotion`):**
   - Ports the proven logic from `cms/src/lib/remotionRender.ts` into a Node route (`POST /api/render/remotion` + job status `GET /api/render/remotion/:jobId`).
   - Receives adapted `manuscripts`, `playerConfig`, `orientation`, `voice`, `backgroundMusic`, `disabledLogo`.
   - Runs `bundle()` (cached), `selectComposition()`, and `renderMedia()` with `onProgress` reporting frame progress back to `DownloadModal.tsx`.
   - Keeps `videoExportRecorder.ts` + `viteTranscodePlugin.ts` intact as an instant client-side fallback if Chromium headless rendering is unavailable in a given environment.

---

### 8. What existing code should be preserved?

The active Vite studio has extensive, working production features that must **NOT** be replaced or regressed:
- **Editorial & Newsroom Pipeline (`src/`):** `StartPage.tsx`, `Newsroom` RSS/cluster fetchers, `EditPage.tsx`, `SegmentList.tsx`, `Segment.tsx`, editorial approval lock (`scriptFingerprint.ts`, `editorialStatus`, `revisions`).
- **Vite Backend Plugins (`plugins/`):** `viteScrapingPlugin.ts` (SSRF-hardened publisher scraper), `viteTtsPlugin.ts` (real `msedge-tts` French voices + word boundaries), `viteMediaPlugin.ts` (Wikimedia/Openverse/upload media handling), `viteTranscodePlugin.ts` (server FFmpeg WebM→MP4 transcode).
- **Legal, Safety & Brand Features:** `blurRegions` face/plate blurring editor (`EditImage.tsx`), media license validation (`licenseValidated`, `author`, `license`, `source`), pronunciation markup `mot [mò]` (`parsePronunciationText`), and brand configs (`/brands/*.json`, `/public/brand_assets/*`, `/public/intro_outro_wipes/*`).
- **Audio UX Features:** `VideofyPlayer.tsx` / `videoExportRecorder.ts` voice-over audio ducking (`motionConfig.ducking`) and word-level karaoke subtitle synchronization (these behaviors should be **ported into** `@videofy/player`, not lost!).
- **Fallback Export (`videoExportRecorder.ts`):** Preserve as a zero-Chromium client-side fallback until headless Remotion rendering is verified across target deployment environments.

---

### 9. What is the safest incremental integration strategy?

A **5-phase strangler/side-by-side strategy** avoids breaking the working Vite app at any commit:

1. **Phase 1 — Package & Schema Foundation (Zero UI Change):**
   - Align Remotion dependency versions (`4.0.433` pinned across `remotion` and `@remotion/*`), configure workspace/alias resolution so Vite & TypeScript import `@videofy/player` cleanly, fix `types/package.json`, and make `@videofy/types` schemas backward-compatible with `src/types/index.ts`.
2. **Phase 2 — Repair Existing `@videofy/player` Bugs & Build Adapter:**
   - Fix `cssStringToReactStyle.ts`, `VideoAsset.tsx` (`volume` `0..1`, `OffthreadVideo` option), `ExternalDisplayArticle.tsx` (`durationInFrames`, per-segment TTS audio + ducking), `getAssetUrl.ts` (`blob:` support), `MapComponent.tsx` (headless/timeout safety + color fallback), `timestamps.ts`, and `Player.tsx` props.
   - Write `remotionAdapter.ts` mapping Edge-TTS segments and `/brand_assets` + `/intro_outro_wipes` Vite public paths.
3. **Phase 3 — Side-by-Side `<Player>` Integration in `PreviewOutput.tsx`:**
   - Mount `@videofy/player` `<Player>` inside `PreviewOutput.tsx` (defaulting or toggleable alongside `VideofyPlayer.tsx`), verifying subtitles, Ken Burns, hotspots, blur regions, intro/wipe/outro cuts, logo, and Edge-TTS sync.
4. **Phase 4 — Extend Scene Templates & Whiteboard / Motion-Graphics Library:**
   - Add `<SceneDispatcher>` in `player/src/Scenes/` supporting `WhiteboardScene` (`@remotion/paths`), `ChartScene`, `TimelineScene`, `AnimatedStatScene` (`number`/`quote` parity + counters), and `CharacterScene`, plus segment template selector controls in `Segment.tsx` / `EditPage`.
5. **Phase 5 — Server-Side Remotion MP4 Render Endpoint (`renderMedia`):**
   - Add `server.ts` (Express + `vite.middlewares`) exposing `POST /api/render/remotion` (adapted from `cms/src/lib/remotionRender.ts`) with progress polling and Chromium fallback to `videoExportRecorder.ts`. Retire `cms/` only once parity is 100% verified.

---

### 10. What are the technical risks of integration?

| Risk | Severity | Details & Mitigation |
| :--- | :--- | :--- |
| **Headless Chromium & WebGL Failure (`MapComponent`) in Container** | **High** | `renderMedia` launches Chrome Headless Shell. Without GPU/ANGLE or `--no-sandbox` inside Docker/gVisor, `maplibre-gl` can hang `delayRender` indefinitely or fail WebGL context creation. **Mitigation:** Pre-test `ensureBrowser()`, configure `chromiumOptions`, remove per-frame `delayRender("Moving camera...")`, and fall back to a static map tile image or SVG geo-card when WebGL fails. |
| **React 19 / Vite 8 / Remotion Bundler Version Skew** | **High** | Root uses `react@^19.3.1` + `vite@^8.3.5` + `typescript@^7.0.2`, while `player/` uses `react@^19.2.4` and `cms/` mixes `@remotion/bundler@^4.0.277` with `4.0.433`. Remotion's webpack bundler (`@remotion/bundler`) uses Webpack internally, separate from Vite 8. **Mitigation:** Pin all `remotion`/`@remotion/*` packages to the exact same version (`4.0.433`), keep Webpack config isolated in `player/src/remotion.config.ts`, and ensure `@videofy/player` imports cleanly in Vite ESM without triggering `@remotion/bundler` on the client. |
| **Per-Segment Audio Sync & Variable Duration (`Edge-TTS`)** | **Medium-High** | `ExternalDisplayArticle` previously sliced a single `meta.audio.src` MP3 by fixed timestamps, whereas Vite calls Edge-TTS per segment (`audioBase64`) whose actual spoken length can differ from word-count estimates. **Mitigation:** Measure real decoded audio durations during `manuscriptProcessor` / `remotionAdapter` prep before computing `getFullDuration` and `calculateMetadata`. |
| **External Asset CORS & Tainted/Blocked Requests (`renderMedia`)** | **Medium** | External Wikimedia/news images or remote music (`static.vg.no`) can return 403/timeout during headless render or fail CORS. **Mitigation:** Proxy external media through Vite's `/api/media/...` or local cache before invoking `renderMedia`, and pass `assetBaseUrl = http://127.0.0.1:3000` (with localhost assets) rather than external origins. |
| **Browser Preview vs MP4 Render Parity** | **Medium** | Using CSS animations or `requestAnimationFrame` inside new whiteboard/chart components works in `<Player>` preview but breaks frame-by-frame headless capture. **Mitigation:** Enforce pure Remotion frame hooks (`useCurrentFrame`, `interpolate`, `spring`, `evolvePath`) for all new scene components. |
| **WebM Alpha Video Decoding (`Intro`/`Outro`/`Wipe`)** | **Low-Medium** | `<OffthreadVideo transparent>` decodes VP8/VP9 alpha `.webm` overlays. Requires testing with the exact `/public/intro_outro_wipes/*.webm` files under `renderMedia` (if alpha decode fails on a host FFmpeg build, pre-key or switch to `vp9` / PNG-sequence fallback). |

---

## Overall Assessment

The repository's legacy Remotion implementation (`@videofy/player` + `cms/src/lib/remotionRender.ts`) is **architecturally valuable and ~70% reusable**, not throwaway code. Its composition tree (`RemotionRoot` → `ArticlesSeries` → `ExternalDisplayArticle`), Ken Burns camera engine, hotspot centering, and server-side `renderMedia` harness provide capabilities that the active Canvas recorder (`videoExportRecorder.ts`) fundamentally lacks—specifically **offline deterministic frame-accurate rendering**, **declarative React SVG/motion-graphics composition**, and **multi-article intro/wipe/outro sequencing**.

However, `@videofy/player` is currently **isolated in uninstalled workspace folders**, **divergent in data schemas (`@videofy/types`)**, **tied to monolithic `meta.audio.src` & `/api/brand-assets/` paths**, and contains **targeted bugs** (`cssStringToReactStyle`, `MapComponent` per-frame `delayRender`, `VideoAsset` `volume={100}`, `getAssetUrl` `blob:` handling) that must be repaired before connecting it to the active Vite app.

---

## Recommended Architecture

The recommended architecture preserves the active React + Vite editorial frontend and Express/Vite API plugins while routing **both** interactive playback and deterministic export through a repaired, scene-extensible `@videofy/player` package:

```mermaid
flowchart TB
    subgraph Active_Vite_UI ["Active Vite Studio (src/)"]
        EditPage["EditPage / Segment Editor<br/>(Script, BlurRegions, GraphicMode, SceneTemplate)"]
        Adapter["remotionAdapter.ts<br/>- Normalize /brand_assets & /intro_outro_wipes<br/>- Inject per-segment Edge-TTS customAudio & words<br/>- Map legacy & new scene templates"]
        Preview["PreviewOutput.tsx<br/>@videofy/player &lt;Player&gt; (30 FPS / 25 FPS)<br/>+ Fallback VideofyPlayer toggle"]
        ExportModal["DownloadModal.tsx"]
    end

    subgraph Remotion_Package ["Shared Composition Engine (@videofy/player + @videofy/types)"]
        Root["RemotionRoot / ArticlesSeries<br/>Intro → Series(Scenes + Wipes) → Outro + Ducking Music + Logo"]
        Dispatcher["SceneDispatcher (inside ExternalDisplayArticle)"]
        MediaScene["MediaScene<br/>ImageAnimation + VideoAsset + SafeMap + BlurRegions"]
        WhiteboardScene["WhiteboardScene<br/>@remotion/paths evolvePath + Hand + Color Reveal"]
        InfographicScene["Infographic / Chart / Timeline / Stat / 2D Character Scenes<br/>useCurrentFrame + spring + interpolate"]
        Captions["Word-Highlighted Captions + PhotoCredits + Progress"]
    end

    subgraph Server_Backend ["Vite / Express Server (server.ts + plugins/)"]
        TtsMedia["/api/tts (msedge-tts) & /api/media (Local Cache/Proxy)"]
        RenderAPI["POST /api/render/remotion<br/>@remotion/bundler + @remotion/renderer (H.264/AAC)"]
        FallbackRec["Client Canvas Fallback<br/>(videoExportRecorder.ts + /api/transcode)"]
    end

    EditPage --> Adapter
    Adapter --> Preview
    Preview --> Root
    Root --> Dispatcher
    Dispatcher --> MediaScene
    Dispatcher --> WhiteboardScene
    Dispatcher --> InfographicScene
    Dispatcher --> Captions

    EditPage --> TtsMedia
    ExportModal -->|"Primary (Server MP4)"| RenderAPI
    RenderAPI -->|Bundles| Root
    ExportModal -.->|"Fallback if Headless Unavailable"| FallbackRec
```

---

## Prioritized Implementation Roadmap

| Phase | Scope & Key Deliverables | Action |
| :--- | :--- | :--- |
| **Phase 1: Workspace & Schema Alignment** | Add `"workspaces": ["player", "types"]` (or Vite aliases + shared deps) in root `package.json`; align `remotion` & `@remotion/*` to exact matching `4.0.433`; clean `types/package.json`; unify `@videofy/types` with `src/types/index.ts` (allowing string IDs, `data:`/`blob:`/relative URLs, `blurRegions`, `graphicMode`, `wordBoundaries`, `author`/`license`/`source`, and optional `scene` template union). | **REPAIR / EXTEND** |
| **Phase 2: Repair Core `@videofy/player` Bugs & Edge-TTS Adapter** | Fix `cssStringToReactStyle.ts`, `getAssetUrl.ts` (`blob:` + `/` paths), `VideoAsset.tsx` (`volume` `0..1`, `OffthreadVideo`), `ExternalDisplayArticle.tsx` (`segmentDurationSeconds`, per-segment TTS audio), `timestamps.ts` (configurable FPS, non-zero min duration), `MapComponent.tsx` (single load handle, safe `easeTo`/static fallback, `colors.map.marker`), and `Player.tsx` (`backgroundMusic` / `disabledLogo` props). Add voice-over ducking in `BackgroundMusic.tsx` and karaoke word highlight in `Text.tsx`. Create `src/lib/remotionAdapter.ts`. | **REPAIR / EXTEND** |
| **Phase 3: Connect `<Player>` to Active Vite `PreviewOutput.tsx`** | Mount `@videofy/player`'s `<Player>` in `PreviewOutput.tsx` (with fallback toggle to `VideofyPlayer.tsx` during QA). Verify 9:16 & 16:9 switching, `/intro_outro_wipes/*.webm`, `/brand_assets/vs-logo.svg`, Edge-TTS audio & karaoke sync, `blurRegions`, and Ken Burns hotspots. | **EXTEND** |
| **Phase 4: Reusable Scene Templates, Whiteboard & Motion Graphics** | Implement `<SceneDispatcher>` + `<SceneFrame>` inside `player/src/Scenes/`. Add `<WhiteboardScene>` (`@remotion/paths` `evolvePath`, pen-tip hand tracking, color mask reveal), `<ChartScene>` (bar/line/donut), `<TimelineScene>`, `<AnimatedStatScene>` (migrating `number`/`quote` cards), and `<CharacterScene>` (2D SVG puppet or Lottie synced to speech intervals). Expose scene template & structured data controls in `Segment.tsx`. | **EXTEND** |
| **Phase 5: Server-Side `renderMedia` Integration (`server.ts`)** | Port `cms/src/lib/remotionRender.ts` into Express `server.ts` (`POST /api/render/remotion` + job progress endpoint) using `http://127.0.0.1:3000` local assets, Chromium container flags, and progress UI in `DownloadModal.tsx`, while retaining `videoExportRecorder.ts` as fallback. Deprecate `cms/` once verified. | **EXTEND / REPLACE (`cms/api/render`)** |

---

## Dependencies to Install, If Necessary

All Remotion packages **must share the exact same version** (e.g. `4.0.433`) to prevent bundle/player runtime conflicts:

- **Core Remotion (Client Preview + Composition Engine — install in workspace/root):**
  - `remotion@4.0.433`
  - `@remotion/player@4.0.433`
  - `@remotion/animation-utils@4.0.433`
  - `@remotion/google-fonts@4.0.433`
  - `@remotion/paths@4.0.433` *(required for SVG whiteboard `evolvePath`, pen coordinate tracking, line graphs, timeline connectors)*
- **Optional Scene-Template Enhancements:**
  - `@remotion/transitions@4.0.433` *(non-video wipe/slide/fade transitions)*
  - `@remotion/lottie@4.0.433` + `lottie-web` *(if using After Effects/Lottie JSON 2D character rigs instead of pure SVG puppets)*
  - `maplibre-gl` *(required in root/player for `MapComponent.tsx`)*
- **Server-Side Video Rendering (`server.ts` / Phase 5):**
  - `@remotion/bundler@4.0.433` *(upgrade from `4.0.277` in `cms/` to match `4.0.433`)*
  - `@remotion/renderer@4.0.433`
  - `express` (if introducing `server.ts` per project full-stack conventions)
- **System / Binary Requirements (Phase 5):**
  - **FFmpeg & FFprobe:** Already installed (`/usr/bin/ffmpeg` 4.4.2).
  - **Chrome Headless Shell / Chromium:** Downloaded via `npx remotion browser ensure` (or pointed to system Chromium via `browserExecutable`), plus container-compatible GL/sandbox options for `maplibre-gl`.

---

## Estimated Complexity of Each Phase

| Phase | Estimated Complexity | Effort & Primary Bottlenecks |
| :--- | :--- | :--- |
| **Phase 1: Workspace & Schema Alignment** | **Low** (1–2 days) | Mostly `package.json`, `tsconfig.json`, and Zod union adjustments; main care needed to avoid React 19 / TypeScript 7 vs 5.9 type friction. |
| **Phase 2: Core `@videofy/player` Repairs & Adapter** | **Medium** (2–4 days) | Fixing `MapComponent` `delayRender`, refactoring `ExternalDisplayArticle` audio slicing for per-segment Edge-TTS + ducking, and matching karaoke highlight styling. |
| **Phase 3: Vite `<Player>` Preview Integration** | **Low–Medium** (1–2 days) | Clean React integration in `PreviewOutput.tsx`; main effort is QA across 9:16/16:9, `blurRegions`, `blob:` uploads, and `.webm` overlay playback. |
| **Phase 4: Whiteboard, Infographics, Timelines & 2D Characters** | **High** (5–8 days) | Requires designing declarative data schemas, authoring deterministic SVG animations (`@remotion/paths`, `spring`), stroke/hand coordinate math, and building intuitive editor forms in `Segment.tsx`. |
| **Phase 5: Server-Side `renderMedia` Pipeline (`server.ts`)** | **Medium–High** (3–5 days) | Porting `remotionRender.ts` is straightforward, but Chromium headless setup, WebGL/MapLibre stability under container constraints, asset proxying, and async job progress streaming require careful testing. |
